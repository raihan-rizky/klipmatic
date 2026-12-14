import type { Sql } from 'postgres'
import { verifyBundle, bundleHash, sha256 } from '../../../packages/hyperframes/src/server'
import { validateRenderProbe } from '../../hyperframes-renderer/src/probe'
import type { ArtifactStorage } from './storage'
import type { RendererClient } from './renderer'
import { completeRenderJob, failRenderJob, withLease, type RenderJob } from './queue'
import { RUNTIME_ID } from '../../../packages/hyperframes/src/runtimeIdentity'
import { processLayerExport } from './layerExport'

export interface RenderDependencies { storage: ArtifactStorage; renderer: RendererClient; signal?: AbortSignal }

export async function uploadRenderArtifact(sql: Sql, job: RenderJob, storage: ArtifactStorage, key: string, bytes: Buffer, mime: string, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  await withLease(sql, job, async tx => { await tx`insert into hyperframe_artifact_gc (object_key, project_id, delete_after) values (${key}, ${job.projectId}, now() + interval '24 hours') on conflict (object_key) do nothing` })
  await storage.put(key, bytes, mime, signal)
  if (sha256(await storage.get(key, signal)) !== sha256(bytes)) throw new Error('Object storage checksum did not match.')
}

export async function processHyperframeJob(sql: Sql, job: RenderJob, dependencies: RenderDependencies): Promise<void> {
  const { signal } = dependencies
  signal?.throwIfAborted()
  if (job.type === 'hyperframes_export') return processLayerExport(sql, job, dependencies, uploadRenderArtifact)
  const shouldRender = job.type !== 'hyperframes_validate' && job.payload.render_only === true
  const revision = await withLease(sql, job, async tx => {
    const [row] = await tx`select r.* from hyperframe_revisions r join projects p on p.id = r.project_id where r.id = ${job.payload.revision_id} and r.project_id = ${job.projectId} and p.user_id = ${job.userId}`
    if (!row) throw new Error('Revision is unavailable.')
    return row
  })
  if (revision.render_status === 'ready') { await withLease(sql, job, tx => completeRenderJob(tx, job)); return }
  const sealed = revision.source_status === 'ready'
  if (shouldRender && !sealed) throw new Error('Rendering requires a validated source.')
  if (sealed && !shouldRender) {
    await withLease(sql, job, async tx => {
      await tx`update hyperframe_projects set active_revision_id=null,updated_at=now() where project_id=${job.projectId} and active_revision_id=${revision.id}`
      await completeRenderJob(tx, job)
    })
    return
  }
  if (sealed && revision.runtime_version !== RUNTIME_ID) throw new Error('This revision requires its original pinned runtime and fonts.')
  const sourceKey = sealed ? revision.source_key : revision.candidate_key
  const expectedHash = sealed ? revision.source_hash : revision.candidate_hash
  if (job.payload.bundle_key !== sourceKey || job.payload.candidate_hash !== expectedHash) throw new Error('The render candidate has been superseded.')
  const bundle = verifyBundle(JSON.parse((await dependencies.storage.get(sourceKey, signal)).toString('utf8')))
  if (bundleHash(bundle) !== expectedHash || JSON.stringify(bundle.output) !== JSON.stringify(Object.fromEntries(['width', 'height', 'fps', 'duration'].map(key => [key, revision.input.output[key]])))) throw new Error('Source integrity check failed.')
  const prefix = `hyperframes/${job.userId}/${job.projectId}/${revision.id}/renders/${expectedHash}`
  if (!sealed) {
    let preflight
    try { preflight = await dependencies.renderer.run(bundle, 'validate', signal, job) }
    catch (error) {
      if ((error as any)?.code !== 'COMPOSITION_INVALID') throw error
      if (Number(revision.repair_attempt) >= 1) { await failRenderJob(sql, job, 'COMPOSITION_INVALID', true); return }
      await withLease(sql, job, async tx => {
        await tx`update hyperframe_revisions set source_status = 'generating', repair_attempt = 1, diagnostics = ${String((error as Error).message).slice(0, 1500)}, updated_at = now() where id = ${revision.id} and candidate_hash = ${expectedHash} and source_status <> 'ready'`
        await tx`insert into jobs (type, payload, user_id, project_id) values ('hyperframes_generate', ${tx.json({ revision_id: revision.id, stage_key: 'generation-1', attempt: 1 })}, ${job.userId}, ${job.projectId}) on conflict do nothing`
        await completeRenderJob(tx, job)
      })
      return
    }
    const poster = Buffer.from(preflight.poster.base64, 'base64')
    const style = preflight.resolvedStyle
    if (!style || !Array.isArray(style.palette) || !Array.isArray(style.fontFamilies) || style.palette.length > 64 || style.fontFamilies.length > 16 || [...style.palette, ...style.fontFamilies].some(value => typeof value !== 'string' || value.length > 256)) throw new Error('Renderer returned invalid style metadata.')
    if (preflight.sourceHash !== expectedHash || poster.length > 8 * 1024 * 1024 || !poster.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) throw new Error('Renderer returned an invalid source preview.')
    const posterKey = `${prefix}/poster-${sha256(poster)}.png`
    await uploadRenderArtifact(sql, job, dependencies.storage, posterKey, poster, 'image/png', signal)
    await withLease(sql, job, async tx => {
      await tx`update hyperframe_revisions set resolved_style = ${tx.json(style)} where id = ${revision.id}`
      await tx`update hyperframe_revisions set source_status = 'ready', render_status = 'pending', source_key = ${sourceKey}, source_hash = ${expectedHash}, poster_key = ${posterKey}, runtime_version = ${RUNTIME_ID}, error_code = null, error_message = null, updated_at = now() where id = ${revision.id} and candidate_hash = ${expectedHash}`
      await tx`update hyperframe_artifact_gc set delete_after = null where object_key in (${sourceKey}, ${posterKey})`
      await tx`update hyperframe_projects set active_revision_id=null,updated_at=now() where project_id=${job.projectId} and active_revision_id=${revision.id}`
      await tx`update hyperframe_revision_inputs set hold_until=null where revision_id=${revision.id}`
      await completeRenderJob(tx, job)
    })
    return
  }
  await withLease(sql, job, async tx => { await tx`update hyperframe_revisions set render_status = 'rendering', updated_at = now() where id = ${revision.id}` })
  const rendered = await dependencies.renderer.run(bundle, 'render', signal, job)
  if (rendered.sourceHash !== expectedHash || !rendered.video || !rendered.probe) throw new Error('Renderer returned an incomplete video.')
  validateRenderProbe(rendered.probe, bundle.output)
  if (rendered.video.base64.length > 140 * 1024 * 1024) throw new Error('Video exceeds the delivery limit.')
  const bytes = Buffer.from(rendered.video.base64, 'base64')
  if (!bytes.length || bytes.length !== rendered.video.bytes || sha256(bytes) !== rendered.video.sha256 || bytes.toString('ascii', 4, 8) !== 'ftyp') throw new Error('Video integrity check failed.')
  const videoKey = `${prefix}/${rendered.video.sha256}.mp4`
  await uploadRenderArtifact(sql, job, dependencies.storage, videoKey, bytes, 'video/mp4', signal)
  await withLease(sql, job, async tx => {
    await tx`insert into media_assets (user_id, project_id, revision_id, source, media_type, status, name, storage_key, mime_type, bytes, width, height, duration_sec, has_audio, sha256) values (${job.userId}, ${job.projectId}, ${revision.id}, 'hyperframes', 'video', 'ready', ${`Revision ${revision.number}`}, ${videoKey}, 'video/mp4', ${bytes.length}, ${bundle.output.width}, ${bundle.output.height}, ${bundle.output.duration}, false, ${rendered.video!.sha256}) on conflict (revision_id) where revision_id is not null do nothing`
    await tx`update hyperframe_revisions set render_status = 'ready', video_key = ${videoKey}, probe = ${tx.json(JSON.parse(JSON.stringify(rendered.probe)))}, error_code = null, error_message = null, updated_at = now() where id = ${revision.id} and source_hash = ${expectedHash}`
    await tx`update hyperframe_artifact_gc set delete_after = null where object_key = ${videoKey}`
    await tx`update hyperframe_projects set active_revision_id = null, updated_at = now() where project_id = ${job.projectId} and active_revision_id = ${revision.id}`
    await tx`update hyperframe_revision_inputs set hold_until = null where revision_id = ${revision.id}`
    await completeRenderJob(tx, job)
  })
}
