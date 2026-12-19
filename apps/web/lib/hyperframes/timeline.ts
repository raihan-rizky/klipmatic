import { randomUUID } from 'node:crypto'
import type { Sql, TransactionSql } from 'postgres'
import { createDefaultEditSpecV3, normalizeEditSpec, normalizeEditSpecV3 } from '@klipmatic/engine'
import { referencedAssetIds, resolveProjectAssets } from '../mediaAssets'
import type { ClipEditorPayload } from '../clipTypes'
import { generatedTimelineContext, loadGeneratedClipEditor } from './editor'
import { HyperframeError, notFound, requireId } from './errors'
import { lockProject } from './projects'
import { finishRequest, reserveRequest } from './requests'
import { requireVersion } from './validation'

async function readyAsset(tx: TransactionSql, userId: string, projectId: string, id: string, savedExport: boolean) {
  const [row] = await tx`select ma.id from media_assets ma where ma.project_id=${projectId} and ma.status='ready' and ma.source='hyperframes' and ma.user_id=${userId}
    and (case when ${savedExport} then ma.export_id else ma.revision_id end)=${id}`
  if (!row) throw new HyperframeError('RENDER_NOT_READY', 'Render this revision before opening it in the timeline.', 409)
  const [asset] = await resolveProjectAssets(tx as unknown as Sql, userId, projectId, [String(row.id)])
  if (!asset) notFound()
  return asset
}

export async function openHyperframeTimeline(sql: Sql, userId: string, projectId: string, revisionId: string, savedExport = false): Promise<{ clipId: string }> {
  requireId(revisionId)
  return sql.begin(async tx => {
    await lockProject(tx, userId, projectId)
    const asset = await readyAsset(tx, userId, projectId, revisionId, savedExport)
    const [existing] = await tx`select id from clips where project_id = ${projectId} and (case when ${savedExport} then origin_export_id else origin_revision_id end) = ${revisionId}`
    if (existing) return { clipId: String(existing.id) }
    const clipId = randomUUID()
    const legacy = normalizeEditSpec({ output: { width: asset.width, height: asset.height, frameRate: 30 }, captions: { enabled: false } })
    const editSpec = createDefaultEditSpecV3(generatedTimelineContext(clipId, asset, [asset]), legacy)
    await tx`insert into clips (id, project_id, origin_revision_id, origin_export_id, edit_spec, duration_sec)
      values (${clipId}, ${projectId}, ${savedExport ? null : revisionId}, ${savedExport ? revisionId : null}, ${tx.json(JSON.parse(JSON.stringify(editSpec)))}, ${asset.duration})`
    return { clipId }
  }) as Promise<{ clipId: string }>
}

export async function appendHyperframeRevision(sql: Sql, userId: string, projectId: string, clipId: string, revisionId: string, requestKey: string, expectedVersion: unknown, savedExport = false): Promise<ClipEditorPayload> {
  requireId(clipId); requireId(revisionId); requireVersion(expectedVersion)
  await sql.begin(async tx => {
    const request = await reserveRequest(tx, userId, requestKey, savedExport ? 'append-export' : 'append-revision', { projectId, clipId, revisionId, expectedVersion })
    await lockProject(tx, userId, projectId)
    if (request.result) return
    const asset = await readyAsset(tx, userId, projectId, revisionId, savedExport)
    const [clip] = await tx`select cl.*, ma.id as base_asset_id from clips cl join media_assets ma
      on ma.project_id=cl.project_id and (ma.revision_id = cl.origin_revision_id or ma.export_id=cl.origin_export_id)
      where cl.id = ${clipId} and cl.project_id = ${projectId} and ma.user_id = ${userId} for update of cl`
    if (!clip) notFound()
    if (clip.edit_version !== expectedVersion) {
      throw new HyperframeError('CLIP_EDIT_CONFLICT', 'Versi klip sudah berubah. Muat timeline tersimpan sebelum menambahkan video.', 409)
    }
    const ids = [...new Set([String(clip.base_asset_id), asset.id, ...referencedAssetIds(clip.edit_spec)])]
    const assets = await resolveProjectAssets(tx as unknown as Sql, userId, projectId, ids)
    const base = assets.find(item => item.id === clip.base_asset_id)!
    const context = generatedTimelineContext(clipId, base, assets)
    const editSpec = normalizeEditSpecV3(clip.edit_spec, context)
    const primary = editSpec.timeline.tracks.find(track => track.id === editSpec.timeline.primaryTrackId)!
    if (primary.locked) throw new HyperframeError('TIMELINE_LOCKED', 'Unlock the main video track before adding a revision.', 409)
    const outputAspect = editSpec.output.width / editSpec.output.height
    const mediaAspect = (asset.width ?? editSpec.output.width) / (asset.height ?? editSpec.output.height)
    const width = Math.min(1, mediaAspect / outputAspect)
    const height = Math.min(1, outputAspect / mediaAspect)
    primary.clips.push({ id: randomUUID(), assetId: asset.id, timelineStart: editSpec.timeline.duration, sourceIn: 0, sourceOut: asset.duration ?? 15, muted: false, fit: 'contain', transform: { x: (1 - width) / 2, y: (1 - height) / 2, width, height } })
    const updated = normalizeEditSpecV3(editSpec, context)
    await tx`update clips set edit_spec = ${tx.json(JSON.parse(JSON.stringify(updated)))}, edit_version = edit_version + 1,
      duration_sec = ${updated.timeline.duration}, updated_at = now() where id = ${clipId}`
    await finishRequest(tx, request.id, projectId, { clipId })
  })
  const payload = await loadGeneratedClipEditor(sql, userId, clipId)
  if (!payload) notFound()
  return payload
}
