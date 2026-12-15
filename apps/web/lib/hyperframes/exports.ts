import { createHash, randomUUID } from 'node:crypto'
import type { Sql, TransactionSql } from 'postgres'
import { deliverMedia } from '../mediaDelivery'
import { inspectR2Upload, publishR2Video, signedR2Get, signedR2Put } from '../r2'
import { HyperframeError, notFound, requireId } from './errors'
import { authorizeLayerImages, validComposition } from './layers'
import { lockProject } from './projects'
import { finishRequest, reserveRequest } from './requests'
import { ownedWorkerProgress, recoverOwnedWorkerJob, type WorkerAvailabilitySnapshot } from '../workerJobs'

export interface SavedVideo {
  id: string
  projectId: string
  revisionId: string
  title: string
  project: string
  status: 'queued' | 'rendering' | 'uploading' | 'ready' | 'failed'
  kind: 'layers' | 'timeline' | 'legacy'
  videoUrl: string | null
  downloadUrl: string | null
  error: string | null
  dimensions?: { width: number; height: number }
  createdAt: string
  browserState?: 'active' | 'retryable' | 'ready'
  workerProgress?: { timedOut: boolean; availability: WorkerAvailabilitySnapshot }
}

const hash = (value: string) => createHash('sha256').update(value).digest('hex')

function dimensions(probe: { width?: number; height?: number } | null) {
  return probe?.width && probe.height ? { width: probe.width, height: probe.height } : undefined
}

export async function listSavedVideos(sql: Sql, userId: string, projectId?: string): Promise<SavedVideo[]> {
  if (projectId) requireId(projectId)
  const projectScope = projectId ? sql`and p.id=${projectId}` : sql`and e.status='ready'`
  const rows = await sql`select e.*,p.title as project from hyperframe_exports e join projects p on p.id=e.project_id
    where p.user_id=${userId} and e.user_id=${userId} ${projectScope} order by e.created_at desc limit 100`
  const legacyScope = projectId ? sql`and p.id=${projectId}` : sql``
  const legacy = await sql`select r.id,r.number,r.project_id,r.created_at,r.probe,p.title from hyperframe_revisions r
    join projects p on p.id=r.project_id where p.user_id=${userId} and r.render_status='ready' ${legacyScope} order by r.created_at desc limit 100`
  const output: SavedVideo[] = await Promise.all(rows.map(async row => {
    const base = '/api/hyperframes/projects/' + row.project_id + '/exports/' + row.id
    const progress = row.kind === 'layers' && !row.browser_layer_export && (row.status === 'queued' || row.status === 'rendering')
      ? await ownedWorkerProgress(sql, userId, String(row.project_id), 'export_id', String(row.id), ['hyperframes_export'])
      : null
    return {
      id: String(row.id), projectId: String(row.project_id), revisionId: String(row.revision_id), title: String(row.label),
      project: String(row.project), status: row.status, kind: row.kind, videoUrl: row.status === 'ready' ? base + '/video' : null,
      downloadUrl: row.status === 'ready' ? base + '/download' : null, error: row.error_message ?? null,
      dimensions: dimensions(row.probe),
      createdAt: new Date(row.completed_at ?? row.created_at).toISOString(),
      ...(row.browser_layer_export ? { browserState: row.status === 'ready' ? 'ready' as const
        : row.browser_lease_expires_at && new Date(row.browser_lease_expires_at).getTime() > Date.now() ? 'active' as const : 'retryable' as const } : {}),
      ...(progress ? { workerProgress: { timedOut: progress.timedOut, availability: progress.availability } } : {}),
    }
  }))
  for (const row of legacy) {
    const base = '/api/hyperframes/projects/' + row.project_id + '/revisions/' + row.id
    output.push({
      id: String(row.id), projectId: String(row.project_id), revisionId: String(row.id), title: 'Versi ' + row.number,
      project: String(row.title), status: 'ready', kind: 'legacy', videoUrl: base + '/video', downloadUrl: base + '/download',
      error: null, dimensions: dimensions(row.probe), createdAt: new Date(row.created_at).toISOString(),
    })
  }
  return output.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

async function enqueueExport(tx: TransactionSql, userId: string, projectId: string, exportId: string, attempt: number) {
  await tx`insert into jobs (type,payload,user_id,project_id,max_attempts) values
    ('hyperframes_export',${tx.json({ export_id: exportId, attempt })},${userId},${projectId},1)`
}

export async function renderLayerSnapshot(sql: Sql, userId: string, projectId: string, revisionId: string, input: Record<string, unknown>) {
  requireId(input.requestKey)
  requireId(revisionId)
  const requestKey = input.requestKey
  const scene = validComposition(input.document)
  if (!scene.layers.some(layer => !layer.hidden && layer.kind !== 'effect')) throw new HyperframeError('EMPTY_TIMELINE', 'Tambahkan lapisan siap sebelum merender.')
  const digest = hash(JSON.stringify(scene))
  return sql.begin(async tx => {
    const receipt = await reserveRequest(tx, userId, requestKey, 'render-layers', { projectId, revisionId, digest })
    await lockProject(tx, userId, projectId)
    if (receipt.result) return receipt.result as { exportId: string }
    const [row] = await tx`select s.document,r.number from hyperframe_layer_scenes s join hyperframe_revisions r on r.id=s.revision_id
      where s.revision_id=${revisionId} and s.project_id=${projectId}`
    if (!row) notFound()
    if (JSON.stringify(validComposition(row.document).output) !== JSON.stringify(scene.output)) throw new HyperframeError('OUTPUT_CHANGED', 'Format ekspor harus sesuai dengan project.')
    await authorizeLayerImages(tx as unknown as Sql, userId, projectId, revisionId, scene)
    const [existing] = await tx`select id from hyperframe_exports where revision_id=${revisionId} and content_hash=${digest} and kind='layers'`
    const exportId = existing ? String(existing.id) : randomUUID()
    if (!existing) {
      await tx`insert into hyperframe_exports (id,project_id,user_id,revision_id,kind,label,snapshot,content_hash,status)
        values (${exportId},${projectId},${userId},${revisionId},'layers',${'Versi ' + row.number},${tx.json(JSON.parse(JSON.stringify(scene)))},${digest},'queued')`
      await enqueueExport(tx, userId, projectId, exportId, 1)
    }
    const result = { exportId }
    await finishRequest(tx, receipt.id, projectId, result)
    return result
  })
}

export async function retryLayerExport(sql: Sql, userId: string, projectId: string, exportId: string, requestKey: string) {
  requireId(projectId)
  requireId(exportId)
  return sql.begin(async tx => {
    const receipt = await reserveRequest(tx, userId, requestKey, 'retry-export', { projectId, exportId })
    if (receipt.result) {
      await lockProject(tx, userId, projectId)
      return receipt.result
    }
    const recovered = await recoverOwnedWorkerJob(tx, userId, projectId, 'export_id', exportId, ['hyperframes_export'])
    if (recovered) {
      await finishRequest(tx, receipt.id, projectId, { exportId })
      return { exportId }
    }
    await lockProject(tx, userId, projectId)
    const [updated] = await tx`update hyperframe_exports set status='queued',attempt=attempt+1,error_message=null
      where id=${exportId} and user_id=${userId} and project_id=${projectId} and status='failed' and kind='layers' returning attempt`
    if (!updated) throw new HyperframeError('RETRY_UNAVAILABLE', 'Render ini belum dapat diulang.', 409)
    await enqueueExport(tx, userId, projectId, exportId, Number(updated.attempt))
    await finishRequest(tx, receipt.id, projectId, { exportId })
    return { exportId }
  })
}

export async function deliverSavedVideo(sql: Sql, userId: string, projectId: string, exportId: string, request: Request, download: boolean) {
  requireId(projectId)
  requireId(exportId)
  const [row] = await sql`select e.video_key,e.bytes from hyperframe_exports e join projects p on p.id=e.project_id
    where e.id=${exportId} and e.project_id=${projectId} and e.user_id=${userId} and p.user_id=${userId} and e.status='ready'`
  if (!row) notFound()
  return deliverMedia(request, { key: String(row.video_key), bytes: Number(row.bytes), mimeType: 'video/mp4' },
    download ? 'klipmatic-' + exportId.slice(0, 8) + '.mp4' : undefined)
}

export async function reserveTimelineUpload(sql: Sql, userId: string, projectId: string, input: Record<string, unknown>) {
  requireId(input.requestKey)
  requireId(input.clipId)
  const { requestKey, clipId, sha256, bytes, snapshot } = input
  if (!Number.isSafeInteger(bytes) || Number(bytes) < 12 || Number(bytes) > 5 * 1024 ** 3 ||
      typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256) || !snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    throw new HyperframeError('INVALID_EXPORT', 'File atau data ekspor tidak valid.')
  }
  const result = await sql.begin(async tx => {
    const receipt = await reserveRequest(tx, userId, requestKey, 'upload-timeline-export', { projectId, clipId, sha256, bytes, snapshot })
    await lockProject(tx, userId, projectId)
    if (receipt.result) return receipt.result as { exportId: string; stagingKey: string }
    const [clip] = await tx`select coalesce(c.origin_revision_id,e.revision_id) revision_id
      from clips c left join hyperframe_exports e on e.id=c.origin_export_id and e.project_id=c.project_id
      where c.project_id=${projectId} and c.id=${clipId}`
    if (!clip?.revision_id) notFound()
    const exportId = randomUUID()
    const stagingKey = ['hyperframes', userId, projectId, 'staging', exportId + '.mp4'].join('/')
    await tx`insert into hyperframe_exports (id,project_id,user_id,revision_id,clip_id,kind,label,snapshot,content_hash,status,staging_key,bytes,sha256)
      values (${exportId},${projectId},${userId},${clip.revision_id},${clipId},'timeline','Edit timeline',${tx.json(JSON.parse(JSON.stringify(snapshot)))},
        ${sha256},'uploading',${stagingKey},${Number(bytes)},${sha256})`
    await tx`insert into hyperframe_artifact_gc (object_key,project_id,delete_after) values (${stagingKey},${projectId},now()+interval '24 hours')`
    await finishRequest(tx, receipt.id, projectId, { exportId, stagingKey })
    return { exportId, stagingKey }
  })
  const [status] = await sql`select status from hyperframe_exports where id=${result.exportId} and project_id=${projectId} and user_id=${userId}`
  if (!status) notFound()
  return { exportId: result.exportId, uploadUrl: status.status === 'ready' ? null : await signedR2Put(result.stagingKey, 'video/mp4') }
}

export async function completeTimelineUpload(sql: Sql, userId: string, projectId: string, exportId: string) {
  requireId(projectId)
  requireId(exportId)
  const [row] = await sql`select e.* from hyperframe_exports e join projects p on p.id=e.project_id
    where e.id=${exportId} and e.project_id=${projectId} and e.user_id=${userId} and p.user_id=${userId} and e.kind='timeline'`
  if (!row) notFound()
  if (row.status === 'ready') return { exportId }
  const { etag, digest } = await inspectR2Upload(String(row.staging_key), Number(row.bytes))
  if (digest !== row.sha256) throw new HyperframeError('EXPORT_INTEGRITY', 'File yang diunggah berubah. Unggah kembali.')
  const key = ['hyperframes', userId, projectId, 'exports', exportId, digest + '.mp4'].join('/')
  await sql`insert into hyperframe_artifact_gc (object_key,project_id,delete_after) values (${key},${projectId},now()+interval '24 hours') on conflict do nothing`
  await publishR2Video(String(row.staging_key), key, etag)
  const { ALL_FORMATS, Input, UrlSource } = await import('mediabunny')
  const input = new Input({ source: new UrlSource(await signedR2Get(key)), formats: ALL_FORMATS })
  let probe
  try {
    const video = await input.getPrimaryVideoTrack()
    const duration = await input.computeDuration()
    if (!video || !Number.isFinite(duration) || duration <= 0 || video.displayWidth <= 0 || video.displayHeight <= 0) {
      throw new HyperframeError('INVALID_EXPORT', 'Video unggahan tidak dapat diputar.')
    }
    probe = { width: video.displayWidth, height: video.displayHeight, duration, hasAudio: !!await input.getPrimaryAudioTrack() }
  } finally { input.dispose() }
  await sql.begin(async tx => {
    await lockProject(tx, userId, projectId)
    const [published] = await tx`update hyperframe_exports set status='ready',video_key=${key},probe=${tx.json(probe)},completed_at=now()
      where id=${exportId} and status='uploading' returning label`
    if (!published) return
    await tx`insert into media_assets (user_id,project_id,export_id,source,media_type,status,name,storage_key,mime_type,bytes,width,height,duration_sec,has_audio,sha256)
      values (${userId},${projectId},${exportId},'hyperframes','video','ready',${published.label},${key},'video/mp4',${Number(row.bytes)},${probe.width},${probe.height},${probe.duration},${probe.hasAudio},${digest})`
    await tx`update hyperframe_artifact_gc set delete_after=null where object_key=${key}`
  })
  return { exportId }
}
