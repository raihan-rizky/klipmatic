import type { Sql } from 'postgres'
import { normalizeEditSpecV3, type TimelineContext } from '@klipmatic/engine'
import type { ClipEditorPayload } from '../clipTypes'
import { referencedAssetIds, resolveProjectAssets, touchProjectAssets, type MediaAssetDto } from '../mediaAssets'

export function generatedTimelineContext(clipId: string, asset: MediaAssetDto, assets: MediaAssetDto[]): TimelineContext {
  return {
    sourceId: clipId,
    candidateAssetId: asset.id,
    candidateDuration: asset.duration ?? 15,
    allowClipStyle: false,
    assets: Object.fromEntries(assets.map(item => [item.id, {
      id: item.id, mediaType: item.mediaType, duration: item.duration,
      width: item.width, height: item.height, hasAudio: item.hasAudio,
    }])),
  }
}

export async function loadGeneratedClipObject(sql: Sql, userId: string, clipId: string): Promise<{ key: string; bytes: number; assetId: string } | null> {
  const [row] = await sql`select ma.id, ma.storage_key, ma.bytes from clips cl join projects p on p.id = cl.project_id join hyperframe_revisions r on r.id = cl.origin_revision_id and r.project_id = p.id join media_assets ma on ma.revision_id = r.id and ma.project_id = p.id and ma.user_id = p.user_id where cl.id = ${clipId} and p.user_id = ${userId} and r.render_status = 'ready' and ma.status = 'ready' and ma.source = 'hyperframes'`
  return row ? { key: String(row.storage_key), bytes: Number(row.bytes), assetId: String(row.id) } : null
}

export async function loadGeneratedClipEditor(sql: Sql, userId: string, clipId: string): Promise<ClipEditorPayload | null> {
  const [row] = await sql`select cl.*, p.title, r.number, ma.id as asset_id from clips cl join projects p on p.id = cl.project_id join hyperframe_revisions r on r.id = cl.origin_revision_id and r.project_id = p.id join media_assets ma on ma.revision_id = r.id and ma.project_id = p.id and ma.user_id = p.user_id where cl.id = ${clipId} and p.user_id = ${userId} and r.render_status = 'ready' and ma.status = 'ready' and ma.source = 'hyperframes'`
  if (!row) return null
  const generated = await sql`select r.id, r.number, ma.id as asset_id from hyperframe_revisions r join media_assets ma on ma.revision_id = r.id where r.project_id = ${row.project_id} and r.render_status = 'ready' and ma.status = 'ready' and ma.user_id = ${userId} order by r.number desc`
  const assetIds = [...new Set([String(row.asset_id), ...referencedAssetIds(row.edit_spec), ...generated.map(item => String(item.asset_id))])]
  await touchProjectAssets(sql, userId, String(row.project_id), assetIds)
  const assets = await resolveProjectAssets(sql, userId, String(row.project_id), assetIds)
  const main = assets.find(item => item.id === row.asset_id)!
  return {
    clip: { id: clipId, projectId: String(row.project_id), candidateId: null, originRevisionId: String(row.origin_revision_id), title: `${row.title} / v${row.number}`, durationSec: main.duration ?? 15, renderStatus: row.render_status, editSpec: normalizeEditSpecV3(row.edit_spec, generatedTimelineContext(clipId, main, assets)), timingPrecision: 'word' },
    words: [], segment: { status: 'ready', url: main.url, jobId: null, errorCode: null }, assets,
    generatedRevisions: generated.map(item => ({ revisionId: String(item.id), number: Number(item.number), assetId: String(item.asset_id) })),
  }
}

export async function updateGeneratedClip(sql: Sql, userId: string, clipId: string, input: { editSpec?: unknown; renderStatus?: unknown }): Promise<{ editSpec: ClipEditorPayload['clip']['editSpec']; renderStatus: string } | null> {
  const [row] = await sql`select cl.project_id, cl.edit_spec, ma.id as asset_id from clips cl join projects p on p.id = cl.project_id join media_assets ma on ma.revision_id = cl.origin_revision_id and ma.project_id = p.id and ma.user_id = p.user_id where cl.id = ${clipId} and p.user_id = ${userId} and ma.status = 'ready' and ma.source = 'hyperframes'`
  if (!row) return null
  const source = input.editSpec ?? row.edit_spec
  const assetIds = [...new Set([String(row.asset_id), ...referencedAssetIds(source)])]
  const assets = await resolveProjectAssets(sql, userId, String(row.project_id), assetIds)
  const main = assets.find(item => item.id === row.asset_id)!
  const editSpec = normalizeEditSpecV3(source, generatedTimelineContext(clipId, main, assets))
  const renderStatus = typeof input.renderStatus === 'string' && ['draft', 'rendering', 'done', 'failed'].includes(input.renderStatus) ? input.renderStatus : 'draft'
  await sql`update clips cl set edit_spec = ${sql.json(JSON.parse(JSON.stringify(editSpec)))}, render_status = ${renderStatus}, duration_sec = ${editSpec.timeline.duration}, updated_at = now() from projects p where cl.id = ${clipId} and p.id = cl.project_id and p.user_id = ${userId}`
  await touchProjectAssets(sql, userId, String(row.project_id), assetIds)
  return { editSpec, renderStatus }
}
