import type { Sql } from 'postgres'
import { bindOperator } from '../generation/creator'
import type { Input } from 'mediabunny'
import { inspectR2Upload, publishR2Video, R2UploadIntegrityError, signedR2Get } from '../r2'
import type { OutputSettings } from '../../../../packages/hyperframes/src/contracts'
import { hasLayerAudio, SOUND_SAMPLE_RATE } from '../../../../packages/hyperframes/src/layer-audio'
import type { BrowserLayerUploadPlan } from './browserExportTypes'
import { ownedLayerExport, requireBrowserLayerUpload, requireExportLease } from './browserLayerExports'
import { HyperframeError } from './errors'
import { validComposition } from './layers'
import { lockProject } from './projects'
import { completeMp4Parts, createMp4Staging, incompleteMp4Upload, planMp4Upload,
  planNewMp4Upload, refreshMp4Staging, signMp4Part } from './mp4Staging'

const integrityError = () => new HyperframeError('EXPORT_INTEGRITY', 'The uploaded MP4 could not be verified. Retry the save.', 409)

export async function reserveBrowserLayerUpload(sql: Sql, userId: string, projectId: string, exportId: string,
  input: unknown): Promise<BrowserLayerUploadPlan> {
  requireBrowserLayerUpload(input)
  return sql.begin(async tx => {
    const row = await ownedLayerExport(tx, userId, projectId, exportId, true)
    if (row.status === 'ready') return { exportId, uploadUrl: null }
    requireExportLease(row, input.leaseId)
    if (row.sha256 && (row.sha256 !== input.sha256 || Number(row.bytes) !== input.bytes)) throw integrityError()
    if (row.staging_key) {
      const staging = await refreshMp4Staging(tx, String(row.staging_key))
      const plan = staging && await planMp4Upload(staging, exportId, input.bytes)
      if (plan) return plan
    }

    await bindOperator(tx, userId)
    await tx`update hyperframe_exports set bytes=${input.bytes},sha256=${input.sha256},status='uploading' where id=${exportId}`
    const staging = await createMp4Staging(tx, userId, projectId, exportId, input.bytes, input.multipart === true)
    await tx`update hyperframe_exports set staging_key=${staging.key} where id=${exportId}`
    return planNewMp4Upload(staging, exportId, input.bytes)
  })
}

export async function signBrowserLayerPart(sql: Sql, userId: string, projectId: string, exportId: string,
  leaseId: string, partNumber: unknown) {
  const pending = await sql.begin(async tx => {
    const row = await ownedLayerExport(tx, userId, projectId, exportId, true)
    if (row.status === 'ready') return null
    requireExportLease(row, leaseId)
    if (row.status !== 'uploading' || !row.staging_key) throw incompleteMp4Upload()
    return { staging: await refreshMp4Staging(tx, String(row.staging_key)), bytes: Number(row.bytes) }
  })
  return pending ? signMp4Part(pending.staging, pending.bytes, partNumber) : { uploadUrl: null }
}

async function verifyBrowserLayerVideo(key: string, expected: OutputSettings, withAudio: boolean) {
  const { MP4, Input, UrlSource } = await import('mediabunny')
  const input = new Input({ source: new UrlSource(await signedR2Get(key)), formats: [MP4] })
  try { return await probeLayerMp4(input, expected, withAudio) }
  finally { input.dispose() }
}

export async function probeLayerMp4(input: Input, expected: OutputSettings, withAudio = false) {
  const { EncodedPacketSink } = await import('mediabunny')
  const tracks = await input.getTracks()
  const video = tracks.find(track => track.isVideoTrack())
  const audio = tracks.find(track => track.isAudioTrack())
  if (tracks.length !== (withAudio ? 2 : 1) || Boolean(audio) !== withAudio || !video?.isVideoTrack() || await video.getCodec() !== 'avc' ||
      video.displayWidth !== expected.width || video.displayHeight !== expected.height) throw integrityError()
  if (audio) {
    const firstAudio = await audio.getFirstTimestamp()
    const lastAudio = await audio.computeDuration()
    const frame = 1 / expected.fps
    // AAC can add a packet of priming or padding around the intended mix.
    if (await audio.getCodec() !== 'aac' || !Number.isFinite(firstAudio) || Math.abs(firstAudio) > frame ||
        !Number.isFinite(lastAudio) || Math.abs(lastAudio - expected.duration) > frame + 1024 / SOUND_SAMPLE_RATE) throw integrityError()
  }
  // Some H.264 encoders add one frame of presentation delay for B-frames.
  const first = await video.getFirstTimestamp()
  if (!Number.isFinite(first) || first < 0 || first * expected.fps > 1.05) throw integrityError()
  const duration = await video.computeDuration() - first
  if (!Number.isFinite(duration) || Math.abs(duration - expected.duration) > 1 / expected.fps) throw integrityError()
  const frameCount = expected.duration * expected.fps
  const timestamps = new Set<number>()
  const packets = new EncodedPacketSink(video).packets(undefined, undefined, { metadataOnly: true })
  for await (const { timestamp } of packets) {
    const position = (timestamp - first) * expected.fps
    const frame = Math.round(position)
    if (!Number.isFinite(position) || frame < 0 || frame >= frameCount || Math.abs(position - frame) > .05 || timestamps.has(frame)) throw integrityError()
    timestamps.add(frame)
  }
  if (timestamps.size !== frameCount) throw integrityError()
  return { width: video.displayWidth, height: video.displayHeight, duration, fps: expected.fps, hasAudio: Boolean(audio) }
}

export async function completeBrowserLayerUpload(sql: Sql, userId: string, projectId: string, exportId: string, leaseId: string,
  probe: typeof verifyBrowserLayerVideo = verifyBrowserLayerVideo) {
  const pending = await sql.begin(async tx => {
    await lockProject(tx, userId, projectId)
    const row = await ownedLayerExport(tx, userId, projectId, exportId, true)
    if (row.status === 'ready') return null
    requireExportLease(row, leaseId)
    if (row.status !== 'uploading' || !row.staging_key || !row.sha256) throw integrityError()
    const stagingKey = String(row.staging_key)
    const staging = await refreshMp4Staging(tx, stagingKey)
    if (!staging) throw incompleteMp4Upload()
    const key = `hyperframes/${userId}/${projectId}/exports/${exportId}/${leaseId}/${row.sha256}.mp4`
    await tx`insert into hyperframe_artifact_gc (object_key,project_id,delete_after) values (${key},${projectId},now()+interval '24 hours') on conflict do nothing`
    return { row, key, staging }
  })
  if (!pending) return { exportId }
  const { row, key, staging } = pending
  const stagingKey = staging.key
  const bytes = Number(row.bytes)
  await completeMp4Parts(staging, bytes)
  let etag: string
  try {
    const inspected = await inspectR2Upload(stagingKey, bytes)
    if (inspected.digest !== row.sha256) throw new R2UploadIntegrityError('The MP4 checksum is invalid.')
    etag = inspected.etag
  } catch (error) {
    if (staging.uploadId && error instanceof R2UploadIntegrityError) {
      // A completed multipart object cannot be repaired in place. The known-bad
      // staging copy stays registered for cleanup while the next save starts anew.
      await sql`update hyperframe_exports set staging_key=null,status='rendering'
        where id=${exportId} and status='uploading' and browser_lease_id=${leaseId} and staging_key=${stagingKey}`
    }
    throw integrityError()
  }
  let metadata: Awaited<ReturnType<typeof probe>>
  try {
    await publishR2Video(stagingKey, key, etag)
    const snapshot = validComposition(row.snapshot)
    const output = snapshot.output
    const withAudio = hasLayerAudio(snapshot)
    metadata = await probe(key, output, withAudio)
    if (metadata.width !== output.width || metadata.height !== output.height || metadata.hasAudio !== withAudio ||
        metadata.fps !== output.fps || !Number.isFinite(metadata.duration) || Math.abs(metadata.duration - output.duration) > 1 / output.fps) throw integrityError()
  } catch { throw integrityError() }
  await sql.begin(async tx => {
    await lockProject(tx, userId, projectId)
    const current = await ownedLayerExport(tx, userId, projectId, exportId, true)
    if (current.status === 'ready') return
    requireExportLease(current, leaseId)
    if (current.staging_key !== stagingKey) throw integrityError()
    await tx`update hyperframe_exports set status='ready',video_key=${key},probe=${tx.json(metadata)},completed_at=now(),
      browser_lease_id=null,browser_lease_expires_at=null where id=${exportId}`
    await tx`insert into media_assets (user_id,project_id,export_id,source,media_type,status,name,storage_key,mime_type,bytes,width,height,duration_sec,has_audio,sha256)
      values (${userId},${projectId},${exportId},'hyperframes','video','ready',${row.label},${key},'video/mp4',${bytes},
        ${metadata.width},${metadata.height},${metadata.duration},${metadata.hasAudio},${row.sha256})`
    await tx`update hyperframe_artifact_gc set delete_after=null where object_key=${key}`
  })
  return { exportId }
}
