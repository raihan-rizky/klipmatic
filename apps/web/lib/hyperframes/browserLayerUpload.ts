import type { Sql } from 'postgres'
import type { Input } from 'mediabunny'
import { inspectR2Upload, publishR2Video, signedR2Get, signedR2Put } from '../r2'
import type { OutputSettings } from '../../../../packages/hyperframes/src/contracts'
import { hasLayerAudio, SOUND_SAMPLE_RATE } from '../../../../packages/hyperframes/src/layer-audio'
import { BROWSER_LAYER_MAX_BYTES } from './browserExportTypes'
import { ownedLayerExport, requireExportLease } from './browserLayerExports'
import { HyperframeError } from './errors'
import { validComposition } from './layers'
import { lockProject } from './projects'

interface BrowserLayerUpload { leaseId: string; bytes: number; sha256: string }

const integrityError = () => new HyperframeError('EXPORT_INTEGRITY', 'The uploaded MP4 could not be verified. Retry the save.', 409)

export async function reserveBrowserLayerUpload(sql: Sql, userId: string, projectId: string, exportId: string, input: BrowserLayerUpload) {
  if (!input || !Number.isSafeInteger(input.bytes) || input.bytes < 12 || input.bytes > BROWSER_LAYER_MAX_BYTES ||
      typeof input.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(input.sha256)) throw new HyperframeError('INVALID_EXPORT', 'Invalid MP4 size or checksum.')
  const key = await sql.begin(async tx => {
    await lockProject(tx, userId, projectId)
    const row = await ownedLayerExport(tx, userId, projectId, exportId, true)
    if (row.status === 'ready') return null
    requireExportLease(row, input.leaseId)
    if (row.staging_key && (row.sha256 !== input.sha256 || Number(row.bytes) !== input.bytes)) throw integrityError()
    const staging = `hyperframes/${userId}/${projectId}/staging/${exportId}-${input.leaseId}.mp4`
    await tx`insert into hyperframe_artifact_gc (object_key,project_id,delete_after) values (${staging},${projectId},now()+interval '24 hours') on conflict do nothing`
    await tx`update hyperframe_exports set staging_key=${staging},bytes=${input.bytes},sha256=${input.sha256},status='uploading' where id=${exportId}`
    return staging
  })
  return { exportId, uploadUrl: key ? await signedR2Put(key, 'video/mp4', 900, input.bytes) : null }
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
    const key = `hyperframes/${userId}/${projectId}/exports/${exportId}/${leaseId}/${row.sha256}.mp4`
    await tx`insert into hyperframe_artifact_gc (object_key,project_id,delete_after) values (${key},${projectId},now()+interval '24 hours') on conflict do nothing`
    return { row, key }
  })
  if (!pending) return { exportId }
  const { row, key } = pending
  let metadata: Awaited<ReturnType<typeof probe>>
  try {
    const { etag, digest } = await inspectR2Upload(String(row.staging_key), Number(row.bytes))
    if (digest !== row.sha256) throw integrityError()
    await publishR2Video(String(row.staging_key), key, etag)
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
    await tx`update hyperframe_exports set status='ready',video_key=${key},probe=${tx.json(metadata)},completed_at=now(),
      browser_lease_id=null,browser_lease_expires_at=null where id=${exportId}`
    await tx`insert into media_assets (user_id,project_id,export_id,source,media_type,status,name,storage_key,mime_type,bytes,width,height,duration_sec,has_audio,sha256)
      values (${userId},${projectId},${exportId},'hyperframes','video','ready',${row.label},${key},'video/mp4',${Number(row.bytes)},
        ${metadata.width},${metadata.height},${metadata.duration},${metadata.hasAudio},${row.sha256})`
    await tx`update hyperframe_artifact_gc set delete_after=null where object_key=${key}`
  })
  return { exportId }
}
