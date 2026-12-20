import { checkClipSceneSources } from '../clipSceneSources'
import type { Sql } from 'postgres'
import { normalizeEditSpecV3, type TimelineContext } from '@klipmatic/engine'
import type { ClipEditorPayload } from '../clipTypes'
import { writeClipEdit, type ClipUpdateInput, type ClipUpdateResult } from '../clipEditWrites'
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
  const [row] = await sql`select ma.id, ma.storage_key, ma.bytes from clips cl join projects p on p.id=cl.project_id
    join media_assets ma on (ma.revision_id=cl.origin_revision_id or ma.export_id=cl.origin_export_id) and ma.project_id=p.id and ma.user_id=p.user_id
    where cl.id=${clipId} and p.user_id=${userId} and ma.status='ready' and ma.source='hyperframes'`
  return row ? { key: String(row.storage_key), bytes: Number(row.bytes), assetId: String(row.id) } : null
}

export async function loadGeneratedClipEditor(sql: Sql, userId: string, clipId: string): Promise<ClipEditorPayload | null> {
  const [row] = await sql`select cl.*,p.title,r.number,ma.id as asset_id,r.id as revision_id,
    exists(select 1 from hyperframe_layer_scenes s where s.revision_id=r.id) as layered_origin
    from clips cl join projects p on p.id=cl.project_id left join hyperframe_exports e on e.id=cl.origin_export_id
    join hyperframe_revisions r on r.id=coalesce(cl.origin_revision_id,e.revision_id) and r.project_id=p.id
    join media_assets ma on (ma.revision_id=cl.origin_revision_id or ma.export_id=cl.origin_export_id) and ma.project_id=p.id and ma.user_id=p.user_id
    where cl.id=${clipId} and p.user_id=${userId} and ma.status='ready' and ma.source='hyperframes'`
  if (!row) return null
  const generated = await sql`select r.id,r.number,ma.id as asset_id,e.id as export_id,ma.name
    from media_assets ma left join hyperframe_exports e on e.id=ma.export_id
    join hyperframe_revisions r on r.id=coalesce(ma.revision_id,e.revision_id) and r.project_id=ma.project_id
    where ma.project_id=${row.project_id} and ma.source='hyperframes' and ma.status='ready' and ma.user_id=${userId} order by ma.created_at desc`
  await checkClipSceneSources(sql, userId, clipId, row.edit_spec)
  const assetIds = [...new Set([String(row.asset_id), ...referencedAssetIds(row.edit_spec), ...generated.map(item => String(item.asset_id))])]
  await touchProjectAssets(sql, userId, String(row.project_id), assetIds)
  const assets = await resolveProjectAssets(sql, userId, String(row.project_id), assetIds)
  const main = assets.find(item => item.id === row.asset_id)!
  return {
    clip: {
      id: clipId, projectId: String(row.project_id), candidateId: null, originRevisionId: String(row.revision_id),
      layeredOrigin: row.layered_origin, title: `${row.title} / v${row.number}`, durationSec: main.duration ?? 15,
      renderStatus: row.render_status, editVersion: row.edit_version, timingPrecision: 'word',
      editSpec: normalizeEditSpecV3(row.edit_spec, generatedTimelineContext(clipId, main, assets)),
    },
    words: [], segment: { status: 'ready', url: main.url, jobId: null, errorCode: null }, assets,
    generatedRevisions: generated.map(item => ({ revisionId: String(item.id), number: Number(item.number), assetId: String(item.asset_id),
      ...(item.export_id ? { exportId: String(item.export_id), name: String(item.name) } : {}) })),
  }
}

export async function updateGeneratedClip(
  sql: Sql, userId: string, clipId: string, input: ClipUpdateInput, expectedVersion: number | null,
): Promise<ClipUpdateResult | null> {
  const [row] = await sql`select cl.project_id,cl.edit_spec,ma.id as asset_id from clips cl join projects p on p.id=cl.project_id
    join media_assets ma on (ma.revision_id=cl.origin_revision_id or ma.export_id=cl.origin_export_id) and ma.project_id=p.id and ma.user_id=p.user_id
    where cl.id=${clipId} and p.user_id=${userId} and ma.status='ready' and ma.source='hyperframes'
    for no key update of cl`
  if (!row) return null
  const source = input.editSpec ?? row.edit_spec
  await checkClipSceneSources(sql, userId, clipId, source)
  const assetIds = [...new Set([String(row.asset_id), ...referencedAssetIds(source)])]
  const assets = await resolveProjectAssets(sql, userId, String(row.project_id), assetIds)
  const main = assets.find(item => item.id === row.asset_id)!
  const editSpec = normalizeEditSpecV3(source, generatedTimelineContext(clipId, main, assets))
  const renderStatus = typeof input.renderStatus === 'string' && ['draft', 'rendering', 'done', 'failed'].includes(input.renderStatus) ? input.renderStatus : 'draft'
  const result = await writeClipEdit(sql, {
    userId, clipId, expectedVersion, editSpec, renderStatus,
    durationSec: expectedVersion === null ? null : editSpec.timeline.duration,
  })
  await touchProjectAssets(sql, userId, String(row.project_id), assetIds)
  return result
}
