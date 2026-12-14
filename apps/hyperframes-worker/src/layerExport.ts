import type { Sql } from 'postgres'
import { bundleHash, sha256 } from '../../../packages/hyperframes/src/server'
import type { BundleAsset } from '../../../packages/hyperframes/src/contracts'
import { parseComposition } from '../../../packages/hyperframes/src/layers'
import { compileLayerBundle } from '../../../packages/hyperframes/src/layer-bundle'
import { validateRenderProbe } from '../../hyperframes-renderer/src/probe'
import type { RenderDependencies, uploadRenderArtifact } from './coordinator'
import { completeRenderJob, withLease, type RenderJob } from './queue'

export async function processLayerExport(
  sql: Sql, job: RenderJob, { storage, renderer, signal }: RenderDependencies, upload: typeof uploadRenderArtifact,
) {
  const exportId = job.payload.export_id
  const attempt = job.payload.attempt
  if (!exportId || !Number.isInteger(attempt) || !attempt) throw new Error('Export authorization is missing.')
  const result = await withLease(sql, job, async tx => {
    const [row] = await tx`select e.* from hyperframe_exports e join projects p on p.id=e.project_id and p.user_id=e.user_id
      where e.id=${exportId} and e.project_id=${job.projectId} and e.user_id=${job.userId} and e.kind='layers'
        and e.attempt=${attempt} and e.status='queued' for update of e`
    if (!row) throw new Error('The export request is not active.')
    await tx`update hyperframe_exports set status='rendering' where id=${exportId}`
    return row
  })
  const scene = parseComposition(result.snapshot)
  if (sha256(JSON.stringify(scene)) !== result.content_hash) throw new Error('Export snapshot checksum did not match.')
  const imageIds = [...new Set(scene.layers.flatMap(layer => layer.kind === 'image' && layer.assetId ? [layer.assetId] : []))]
  const available = imageIds.length ? await sql`select i.path,i.snapshot_key,i.mime_type,i.sha256,i.bytes,
      split_part(split_part(i.path,'/',2),'.',1) as asset_id
    from hyperframe_revision_inputs i join projects p on p.id=i.project_id
    where i.revision_id=${result.revision_id} and i.project_id=${job.projectId} and p.user_id=${job.userId} and i.snapshot_key is not null
      and split_part(split_part(i.path,'/',2),'.',1)=any(${imageIds}::text[])` : []
  const images: Record<string, string> = {}
  const assets: BundleAsset[] = []
  for (const image of available) {
    const content = await storage.get(String(image.snapshot_key), signal)
    if (content.length !== Number(image.bytes) || sha256(content) !== image.sha256) throw new Error('Image snapshot checksum did not match.')
    const path = String(image.path)
    const mimeType = image.mime_type as BundleAsset['mimeType']
    images[String(image.asset_id)] = path
    assets.push({ path, mimeType, sha256: String(image.sha256), base64: content.toString('base64') })
  }
  const bundle = compileLayerBundle(scene, assets, images)
  const rendered = await renderer.run(bundle, 'render', signal, job)
  if (rendered.sourceHash !== bundleHash(bundle) || !rendered.video || !rendered.probe) throw new Error('Renderer returned an incomplete video.')
  validateRenderProbe(rendered.probe, scene.output)
  if (rendered.video.base64.length > 140 * 1024 * 1024) throw new Error('Video exceeds the delivery limit.')
  const bytes = Buffer.from(rendered.video.base64, 'base64')
  const digest = sha256(bytes)
  if (bytes.length !== rendered.video.bytes || digest !== rendered.video.sha256 || bytes.toString('ascii', 4, 8) !== 'ftyp') {
    throw new Error('Export integrity check failed.')
  }
  const key = ['hyperframes', job.userId, job.projectId, 'exports', exportId, digest + '.mp4'].join('/')
  await upload(sql, job, storage, key, bytes, 'video/mp4', signal)
  await withLease(sql, job, async tx => {
    await tx`update hyperframe_exports set status='ready',video_key=${key},bytes=${bytes.length},sha256=${digest},
      probe=${tx.json({ ...rendered.probe! })},completed_at=now(),error_message=null where id=${exportId} and attempt=${attempt}`
    const { width, height, duration } = scene.output
    await tx`insert into media_assets (user_id,project_id,export_id,source,media_type,status,name,storage_key,mime_type,bytes,width,height,duration_sec,has_audio,sha256)
      values (${job.userId},${job.projectId},${exportId},'hyperframes','video','ready',${result.label},${key},'video/mp4',${bytes.length},${width},${height},${duration},false,${digest})`
    await tx`update hyperframe_artifact_gc set delete_after=null where object_key=${key}`
    await completeRenderJob(tx, job)
  })
}
