import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { BufferSource, BufferTarget, EncodedPacketSink, EncodedVideoPacketSource, Input, MP4, Mp4OutputFormat, Output, type EncodedPacket } from 'mediabunny'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import type { Sql } from 'postgres'
import { freshDb, makeUser } from '../../../packages/db/test/helpers'
import { createComposition, makeLayer, makeSoundLayer } from '../../../packages/hyperframes/src/layers'
import { beginBrowserLayerExport } from '../lib/hyperframes/browserLayerExports'
import { completeBrowserLayerUpload, probeLayerMp4, reserveBrowserLayerUpload } from '../lib/hyperframes/browserLayerUpload'
import { createBlankLayerScene } from '../lib/hyperframes/layers'
import { createHyperframeProject } from '../lib/hyperframes/projects'
import { openHyperframeTimeline } from '../lib/hyperframes/timeline'
import { DEFAULT_DRAFT } from '../lib/hyperframes/types'

const storage = vi.hoisted(() => ({ signedR2Put: vi.fn(), signedR2Get: vi.fn(), inspectR2Upload: vi.fn(), publishR2Video: vi.fn() }))
vi.mock('../lib/r2', async importOriginal => ({ ...await importOriginal<typeof import('../lib/r2')>(), ...storage }))

let sql: Sql
beforeAll(async () => { sql = await freshDb() }, 120_000)
afterAll(async () => { await sql?.end() })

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
  await reserveBrowserLayerUpload(sql, owner, projectId, exportId, { leaseId, bytes: 300, sha256: hash })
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
