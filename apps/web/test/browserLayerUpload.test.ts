import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { BufferSource, BufferTarget, EncodedPacketSink, EncodedVideoPacketSource, Input, MP4, Mp4OutputFormat, Output, type EncodedPacket } from 'mediabunny'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import type { Sql } from 'postgres'
import { freshDb, makeUser } from '../../../packages/db/test/helpers'
import { cleanArtifacts } from '../../hyperframes-worker/src/cleanup'
import { listProjectUploads } from '../lib/mediaAssets'
import { createComposition, makeLayer, makeSoundLayer } from '../../../packages/hyperframes/src/layers'
import { BROWSER_LAYER_MULTIPART_THRESHOLD, BROWSER_LAYER_PART_BYTES } from '../lib/hyperframes/browserExportTypes'
import { beginBrowserLayerExport, resumeBrowserLayerSave } from '../lib/hyperframes/browserLayerExports'
import { completeBrowserLayerUpload, probeLayerMp4, reserveBrowserLayerUpload, signBrowserLayerPart } from '../lib/hyperframes/browserLayerUpload'
import { completeTimelineUpload, reserveTimelineUpload, signTimelineUploadPart } from '../lib/hyperframes/exports'
import { createBlankLayerScene } from '../lib/hyperframes/layers'
import { createHyperframeProject } from '../lib/hyperframes/projects'
import { openHyperframeTimeline } from '../lib/hyperframes/timeline'
import { DEFAULT_DRAFT } from '../lib/hyperframes/types'

const storage = vi.hoisted(() => ({ signedR2Put: vi.fn(), signedR2Get: vi.fn(), inspectR2Upload: vi.fn(), publishR2Video: vi.fn(),
  startR2MultipartVideo: vi.fn(), listR2UploadParts: vi.fn(), signedR2UploadPart: vi.fn(), completeR2UploadParts: vi.fn(), stagedR2VideoExists: vi.fn() }))
vi.mock('../lib/r2', async importOriginal => ({ ...await importOriginal<typeof import('../lib/r2')>(), ...storage }))

let sql: Sql
beforeAll(async () => { sql = await freshDb() }, 120_000)
afterAll(async () => { await sql?.end() })
beforeEach(() => vi.resetAllMocks())

test.each(['expired', 'already cleaned'] as const)('releases quota after timeline staging is %s and rechecks it on resume', async reason => {
  const owner = await makeUser(sql, `quota-${reason.replace(' ', '-')}@example.test`)
  const { projectId } = await createHyperframeProject(sql, owner, randomUUID())
  const { revisionId } = await createBlankLayerScene(sql, owner, projectId, DEFAULT_DRAFT, randomUUID())
  const [clip] = await sql`insert into clips (project_id, origin_revision_id) values (${projectId}, ${revisionId}) returning id`
  const mib = 1024 * 1024
  const payload = { bytes: 200 * mib, clipId: clip!.id, requestKey: randomUUID(), sha256: '1'.repeat(64), snapshot: {} }
  const abandoned = await reserveTimelineUpload(sql, owner, projectId, payload)
  const [row] = await sql`select staging_key from hyperframe_exports where id=${abandoned.exportId}`
  const key = String(row!.staging_key)
  if (reason === 'expired') await sql`update hyperframe_artifact_gc set delete_after=now() where object_key=${key}`
  else await sql`delete from hyperframe_artifact_gc where object_key=${key}`
  const cleaner = { abortMultipart: vi.fn(), delete: vi.fn() }
  if (reason === 'already cleaned') {
    await sql.begin(async tx => {
      await tx`select id from hyperframe_exports where id=${abandoned.exportId} for update`
      await cleanArtifacts(sql, cleaner)
      expect((await listProjectUploads(sql, owner, projectId)).usage.usedBytes).toBe(200 * mib)
    })
  }
  await cleanArtifacts(sql, cleaner)
  expect((await listProjectUploads(sql, owner, projectId)).usage.usedBytes).toBe(0)

  const next = await reserveTimelineUpload(sql, owner, projectId, { ...payload, bytes: 101 * mib, requestKey: randomUUID() })
  await cleanArtifacts(sql, cleaner)
  expect((await listProjectUploads(sql, owner, projectId)).usage.usedBytes).toBe(101 * mib)
  await expect(reserveTimelineUpload(sql, owner, projectId, payload)).rejects.toThrow('STORAGE_LIMIT')
  await sql`update hyperframe_artifact_gc set delete_after=now() where object_key=(select staging_key from hyperframe_exports where id=${next.exportId})`
  await cleanArtifacts(sql, cleaner)
  const resumed = await reserveTimelineUpload(sql, owner, projectId, payload)
  expect(resumed.exportId).toBe(abandoned.exportId)
  expect((await listProjectUploads(sql, owner, projectId)).usage.usedBytes).toBe(200 * mib)
  expect(await sql`select status, staging_key <> ${key} as fresh from hyperframe_exports where id=${resumed.exportId}`)
    .toEqual([{ status: 'uploading', fresh: true }])
})

test('timeline retries reuse the same export and request only the missing MP4 parts', async () => {
  const owner = await makeUser(sql, 'timeline-resumable@example.test')
  const other = await makeUser(sql, 'timeline-upload-other@example.test')
  const { projectId } = await createHyperframeProject(sql, owner, randomUUID())
  const { revisionId } = await createBlankLayerScene(sql, owner, projectId, DEFAULT_DRAFT, randomUUID())
  const [clip] = await sql`insert into clips (project_id, origin_revision_id)
    values (${projectId}, ${revisionId}) returning id`
  const bytes = BROWSER_LAYER_MULTIPART_THRESHOLD + 500
  const payload = { bytes, clipId: clip!.id, requestKey: randomUUID(), sha256: 'd'.repeat(64), snapshot: {}, multipart: true }
  storage.startR2MultipartVideo.mockResolvedValue('timeline-storage-upload')
  const initial = await reserveTimelineUpload(sql, owner, projectId, payload)
  expect(initial.multipart).toEqual({ partBytes: BROWSER_LAYER_PART_BYTES, uploaded: [] })
  storage.listR2UploadParts.mockResolvedValue([{ partNumber: 1, bytes: BROWSER_LAYER_PART_BYTES, etag: 'initial-part' }])
  const resumed = await reserveTimelineUpload(sql, owner, projectId, payload)
  expect(resumed).toEqual({ exportId: initial.exportId, uploadUrl: null, multipart: { partBytes: BROWSER_LAYER_PART_BYTES, uploaded: [1] } })
  expect(storage.startR2MultipartVideo).toHaveBeenCalledOnce()
  await expect(completeTimelineUpload(sql, owner, projectId, resumed.exportId)).rejects.toMatchObject({ code: 'EXPORT_UPLOAD_INCOMPLETE' })
  await expect(signTimelineUploadPart(sql, other, projectId, resumed.exportId, 2)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  storage.signedR2UploadPart.mockResolvedValue('https://storage.test/timeline-part-3')
  expect(await signTimelineUploadPart(sql, owner, projectId, resumed.exportId, 3)).toEqual({ uploadUrl: 'https://storage.test/timeline-part-3' })
  expect(storage.signedR2UploadPart).toHaveBeenCalledWith(expect.any(String), 'timeline-storage-upload', 3, 500)
})

test('a stale object cannot publish and repeated completion saves one immutable video', async () => {
  const owner = await makeUser(sql, 'browser-upload@example.test')
  const { projectId } = await createHyperframeProject(sql, owner, randomUUID())
  const { revisionId } = await createBlankLayerScene(sql, owner, projectId, DEFAULT_DRAFT, randomUUID())
  const document = { ...createComposition(DEFAULT_DRAFT.output), layers: [makeLayer('text', 'title', 0, 90)] }
  const claim = await beginBrowserLayerExport(sql, owner, projectId, revisionId, { document, requestKey: randomUUID() })
  if (claim.state !== 'claimed') throw new Error('Missing lease')
  const hash = 'a'.repeat(64)
  const { exportId, leaseId } = claim
  await expect(reserveBrowserLayerUpload(sql, owner, projectId, exportId, { leaseId, bytes: 105 * 1024 * 1024 + 1, sha256: hash })).rejects.toMatchObject({ code: 'INVALID_EXPORT' })
  storage.signedR2Put.mockResolvedValue('https://storage.test/single')
  expect(await reserveBrowserLayerUpload(sql, owner, projectId, exportId, { leaseId, bytes: 300, sha256: hash, multipart: true }))
    .toEqual({ exportId, uploadUrl: 'https://storage.test/single' })
  expect(storage.startR2MultipartVideo).not.toHaveBeenCalled()
  await expect(reserveBrowserLayerUpload(sql, owner, projectId, exportId, { leaseId, bytes: 301, sha256: hash })).rejects.toMatchObject({ code: 'EXPORT_INTEGRITY' })
  storage.inspectR2Upload.mockResolvedValue({ digest: hash, etag: 'checked' })
  storage.publishR2Video.mockRejectedValueOnce(new Error('object replaced')).mockResolvedValue(undefined)
  const probe = async () => ({ ...document.output, hasAudio: false })
  await expect(completeBrowserLayerUpload(sql, owner, projectId, exportId, leaseId, probe)).rejects.toMatchObject({ code: 'EXPORT_INTEGRITY' })
  expect(await completeBrowserLayerUpload(sql, owner, projectId, exportId, leaseId, probe)).toEqual({ exportId })
  expect(await completeBrowserLayerUpload(sql, owner, projectId, exportId, leaseId, probe)).toEqual({ exportId })
  expect(await sql`select status,sha256 from hyperframe_exports where id=${exportId}`).toEqual([{ status: 'ready', sha256: hash }])
  expect(await sql`select id from media_assets where export_id=${exportId}`).toHaveLength(1)
})

test('multipart reuses stored parts across lease expiry and verifies before publishing', async () => {
  const owner = await makeUser(sql, 'browser-resumable-mp4@example.test')
  const other = await makeUser(sql, 'other-resumable-mp4@example.test')
  const { projectId } = await createHyperframeProject(sql, owner, randomUUID())
  const { revisionId } = await createBlankLayerScene(sql, owner, projectId, DEFAULT_DRAFT, randomUUID())
  const document = { ...createComposition(DEFAULT_DRAFT.output), layers: [makeLayer('text', 'title', 0, 90)] }
  const claim = await beginBrowserLayerExport(sql, owner, projectId, revisionId, { document, requestKey: randomUUID() })
  if (claim.state !== 'claimed') throw new Error('Missing lease')
  const { exportId, leaseId } = claim
  const sha256 = 'c'.repeat(64)
  const bytes = BROWSER_LAYER_MULTIPART_THRESHOLD + 365
  const partBytes = BROWSER_LAYER_PART_BYTES
  const input = { leaseId, bytes, sha256, multipart: true }
  const first = { partNumber: 1, bytes: partBytes, etag: 'one' }
  const second = { partNumber: 2, bytes: partBytes, etag: 'two' }
  const third = { partNumber: 3, bytes: 365, etag: 'three' }
  storage.startR2MultipartVideo.mockResolvedValue('storage-session')
  storage.listR2UploadParts.mockResolvedValue([first, { ...second, bytes: partBytes - 1 }])
  storage.signedR2UploadPart.mockResolvedValue('https://storage.test/signed')
  const initial = await reserveBrowserLayerUpload(sql, owner, projectId, exportId, input)
  expect(initial).toEqual({ exportId, uploadUrl: null, multipart: { partBytes, uploaded: [] } })
  const [staging] = await sql`select staging_key from hyperframe_exports where id=${exportId}`
  expect(await sql`select multipart_upload_id,multipart_part_bytes from hyperframe_artifact_gc where object_key=${staging!.staging_key}`)
    .toEqual([{ multipart_upload_id: 'storage-session', multipart_part_bytes: partBytes }])
  await sql`update hyperframe_exports set browser_lease_expires_at=now()-interval '1 second' where id=${exportId}`
  await expect(signBrowserLayerPart(sql, owner, projectId, exportId, leaseId, 2)).rejects.toMatchObject({ code: 'EXPORT_LEASE_LOST' })
  await expect(resumeBrowserLayerSave(sql, other, projectId, exportId, randomUUID(), input)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  const requestKey = randomUUID()
  const resumed = await resumeBrowserLayerSave(sql, owner, projectId, exportId, requestKey, input)
  if (resumed.state !== 'claimed') throw new Error('Missing recovered lease')
  expect(resumed.leaseId).not.toBe(leaseId)
  expect(await resumeBrowserLayerSave(sql, owner, projectId, exportId, requestKey, input)).toMatchObject({ leaseId: resumed.leaseId })
  expect(await resumeBrowserLayerSave(sql, owner, projectId, exportId, randomUUID(), input)).toMatchObject({ state: 'active' })
  const renewed = { ...input, leaseId: resumed.leaseId }
  expect(await reserveBrowserLayerUpload(sql, owner, projectId, exportId, renewed))
    .toEqual({ exportId, uploadUrl: null, multipart: { partBytes, uploaded: [1] } })
  expect(storage.startR2MultipartVideo).toHaveBeenCalledOnce()
  expect(storage.listR2UploadParts).toHaveBeenCalledWith(staging!.staging_key, 'storage-session')
  await expect(signBrowserLayerPart(sql, owner, projectId, exportId, renewed.leaseId, 4)).rejects.toMatchObject({ code: 'INVALID_EXPORT' })
  await expect(signBrowserLayerPart(sql, owner, projectId, exportId, renewed.leaseId, 3)).resolves.toEqual({ uploadUrl: 'https://storage.test/signed' })
  expect(storage.signedR2UploadPart).toHaveBeenCalledWith(staging!.staging_key, 'storage-session', 3, 365)

  const probe = vi.fn(async () => ({ ...document.output, hasAudio: false }))
  await expect(completeBrowserLayerUpload(sql, owner, projectId, exportId, renewed.leaseId, probe))
    .rejects.toMatchObject({ code: 'EXPORT_UPLOAD_INCOMPLETE' })
  expect(storage.completeR2UploadParts).not.toHaveBeenCalled()
  expect(storage.inspectR2Upload).not.toHaveBeenCalled()
  storage.listR2UploadParts.mockResolvedValueOnce([third, first, second]).mockResolvedValue(null)
  storage.stagedR2VideoExists.mockResolvedValue(true)
  storage.completeR2UploadParts.mockRejectedValueOnce(new Error('Completion response lost'))
  storage.inspectR2Upload.mockResolvedValue({ digest: sha256, etag: 'assembled' })
  await expect(completeBrowserLayerUpload(sql, owner, projectId, exportId, renewed.leaseId, probe)).rejects.toThrow('Completion response lost')
  expect(await reserveBrowserLayerUpload(sql, owner, projectId, exportId, renewed)).toEqual({ exportId, uploadUrl: null })
  expect(await completeBrowserLayerUpload(sql, owner, projectId, exportId, renewed.leaseId, probe)).toEqual({ exportId })
  expect(storage.completeR2UploadParts).toHaveBeenCalledWith(staging!.staging_key, 'storage-session', [first, second, third])
  expect(storage.completeR2UploadParts).toHaveBeenCalledOnce()
  expect(storage.inspectR2Upload).toHaveBeenCalledWith(staging!.staging_key, bytes)
  expect(probe).toHaveBeenCalledOnce()
  expect(await sql`select id from media_assets where export_id=${exportId}`).toHaveLength(1)
})

test('an audible claim rejects silent output and preserves audio when reopened', async () => {
  const owner = await makeUser(sql, 'browser-audio@example.test')
  const { projectId } = await createHyperframeProject(sql, owner, randomUUID())
  const { revisionId } = await createBlankLayerScene(sql, owner, projectId, DEFAULT_DRAFT, randomUUID())
  const cue = makeSoundLayer('click', 'builtin:sfx:click', 30, 450, 30)
  const document = { ...createComposition(DEFAULT_DRAFT.output), layers: [makeLayer('text', 'title', 0, 90), cue] }
  const claim = await beginBrowserLayerExport(sql, owner, projectId, revisionId, { document, requestKey: randomUUID() })
  if (claim.state !== 'claimed') throw new Error('Missing lease')
  cue.hidden = true
  const hash = 'b'.repeat(64)
  await reserveBrowserLayerUpload(sql, owner, projectId, claim.exportId, { leaseId: claim.leaseId, bytes: 300, sha256: hash })
  storage.inspectR2Upload.mockResolvedValue({ digest: hash, etag: 'audio-checked' })
  storage.publishR2Video.mockResolvedValue(undefined)
  const silent = vi.fn(async () => ({ ...document.output, hasAudio: false }))
  await expect(completeBrowserLayerUpload(sql, owner, projectId, claim.exportId, claim.leaseId, silent)).rejects.toMatchObject({ code: 'EXPORT_INTEGRITY' })
  expect(silent).toHaveBeenCalledWith(expect.any(String), document.output, true)
  await completeBrowserLayerUpload(sql, owner, projectId, claim.exportId, claim.leaseId, async () => ({ ...document.output, hasAudio: true }))
  expect(await sql`select has_audio from media_assets where export_id=${claim.exportId}`).toEqual([{ has_audio: true }])
  const { clipId } = await openHyperframeTimeline(sql, owner, projectId, claim.exportId, true)
  const [clip] = await sql`select edit_spec from clips where id=${clipId}`
  expect(clip?.edit_spec.timeline.tracks).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: 'audio', clips: [expect.objectContaining({ muted: false })] }),
  ]))
})

test('accepts an encoder presentation offset of one frame and still rejects gaps or a longer offset', async () => {
  const fixture = await readFile(new URL('../../downloader/scripts/fixtures/browser-smoke.mp4', import.meta.url))
  const input = new Input({ source: new BufferSource(fixture), formats: [MP4] })
  const video = (await input.getPrimaryVideoTrack())!
  const decoderConfig = (await video.getDecoderConfig())!
  const frames: EncodedPacket[] = []
  for await (const frame of new EncodedPacketSink(video).packets()) frames.push(frame)
  input.dispose()

  async function probe(startFrames: number, gap = false) {
    const target = new BufferTarget()
    const output = new Output({ format: new Mp4OutputFormat(), target })
    const source = new EncodedVideoPacketSource('avc')
    output.addVideoTrack(source, { frameRate: 30 })
    await output.start()
    for (let loop = 0; loop < 25; loop++) {
      for (const frame of frames) {
        const index = loop * 12 + Math.round(frame.timestamp * 12)
        const timestamp = (index + startFrames + (gap && index === 45 ? 1 : 0)) / 30
        await source.add(frame.clone({ timestamp, duration: 1 / 30 }), { decoderConfig })
      }
    }
    await output.finalize()
    const shifted = new Input({ source: new BufferSource(target.buffer!), formats: [MP4] })
    try { return await probeLayerMp4(shifted, { width: 128, height: 96, fps: 30, duration: 10 }) }
    finally { shifted.dispose() }
  }

  await expect(probe(1)).resolves.toMatchObject({ width: 128, height: 96, fps: 30, duration: 10 })
  await expect(probe(2)).rejects.toMatchObject({ code: 'EXPORT_INTEGRITY' })
  await expect(probe(1, true)).rejects.toMatchObject({ code: 'EXPORT_INTEGRITY' })
})
