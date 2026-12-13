import { createHash } from 'node:crypto'
import type { Sql } from 'postgres'
import { deliverMedia } from '../mediaDelivery'
import { putPrivateR2Bytes, readR2Bytes } from '../r2'
import { HyperframeError, notFound, requireId } from './errors'
import { lockProject } from './projects'

const imageLimit = 10 * 1024 * 1024
const extensions: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }

export async function layerAssets(sql: Sql, userId: string, projectId: string, revisionId: string) {
  requireId(projectId)
  requireId(revisionId)
  return sql<{ assetId: string; key: string; bytes: number; mimeType: string; path: string; sha256: string }[]>`
    select split_part(split_part(i.path, '/', 2), '.', 1) as "assetId", i.snapshot_key as key,
      i.bytes as bytes, i.mime_type as "mimeType", i.path, i.sha256
    from hyperframe_revision_inputs i join projects p on p.id=i.project_id
    where i.revision_id=${revisionId} and i.project_id=${projectId} and p.user_id=${userId} and i.snapshot_key is not null
  `
}

export async function deliverLayerAsset(sql: Sql, userId: string, projectId: string, revisionId: string, assetId: string, request: Request) {
  requireId(assetId)
  const image = (await layerAssets(sql, userId, projectId, revisionId)).find(asset => asset.assetId === assetId)
  if (!image) notFound()
  return deliverMedia(request, { ...image, bytes: Number(image.bytes) })
}

export async function snapshotLayerAsset(sql: Sql, userId: string, projectId: string, revisionId: string, assetId: unknown) {
  requireId(projectId)
  requireId(revisionId)
  requireId(assetId)
  if ((await layerAssets(sql, userId, projectId, revisionId)).some(asset => asset.assetId === assetId)) return { assetId }
  const [asset] = await sql`select a.storage_key,a.bytes,a.mime_type from media_assets a
    join hyperframe_layer_scenes s on s.project_id=a.project_id
    where a.id=${assetId} and a.project_id=${projectId} and a.user_id=${userId} and s.revision_id=${revisionId}
      and a.source='upload' and a.status='ready' and a.media_type='image' and a.width*a.height<=32000000 and a.expires_at>now()`
  if (!asset || !extensions[asset.mime_type] || Number(asset.bytes) > imageLimit) throw new HyperframeError('INPUT_NOT_READY', 'Pilih gambar PNG, JPEG, atau WebP yang sudah siap.')
  const bytes = await readR2Bytes(String(asset.storage_key), imageLimit)
  if (bytes.length !== Number(asset.bytes)) throw new HyperframeError('INPUT_INVALID', 'Gambar berubah selama persiapan.')
  const digest = createHash('sha256').update(bytes).digest('hex')
  const filename = assetId + '.' + extensions[asset.mime_type]
  const path = 'assets/' + filename
  const key = ['hyperframes', userId, projectId, revisionId, 'inputs', digest, filename].join('/')
  await sql`insert into hyperframe_artifact_gc (object_key,project_id,delete_after) values (${key},${projectId},now()+interval '24 hours') on conflict do nothing`
  await putPrivateR2Bytes(key, bytes, String(asset.mime_type))
  if (createHash('sha256').update(await readR2Bytes(key, imageLimit)).digest('hex') !== digest) throw new Error('Verifikasi penyimpanan gambar gagal.')
  await sql.begin(async tx => {
    await lockProject(tx, userId, projectId)
    await tx`insert into hyperframe_revision_inputs (project_id,revision_id,asset_id,path,mime_type,snapshot_key,sha256,bytes,hold_until)
      values (${projectId},${revisionId},${assetId},${path},${asset.mime_type},${key},${digest},${bytes.length},null)
      on conflict (revision_id,path) do update set snapshot_key=coalesce(hyperframe_revision_inputs.snapshot_key, excluded.snapshot_key),
      sha256=coalesce(hyperframe_revision_inputs.sha256,excluded.sha256),bytes=coalesce(hyperframe_revision_inputs.bytes,excluded.bytes),hold_until=null`
    await tx`update hyperframe_artifact_gc set delete_after=null where object_key=${key}
      and exists(select 1 from hyperframe_revision_inputs where revision_id=${revisionId} and snapshot_key=${key})`
    await tx`update hyperframe_layer_scenes set sequence=sequence+1,updated_at=now() where revision_id=${revisionId}`
  })
  return { assetId }
}
