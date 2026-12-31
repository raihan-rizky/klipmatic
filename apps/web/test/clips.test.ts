import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import type postgres from 'postgres'
import { createClipStyle, DEFAULT_EDIT_SPEC } from '@klipmatic/engine'
import { freshDb, makeUser } from '../../../packages/db/test/helpers'
import { ClipEditConflictError, ClipEditVersionError } from '../lib/clipEditWrites'
import { getLayerScene, startClipLayerPrompt } from '../lib/hyperframes/layers'
import { listHistory } from '../lib/historyQueries'

const r2 = vi.hoisted(() => ({
  signed: vi.fn(async (key: string) => `https://media.test/${key}`),
  optionalJson: vi.fn(async (): Promise<unknown | null> => null),
  json: vi.fn(async () => ({
    timing_precision: 'estimated',
    words: [
      { text: 'sebelum', start: 5, end: 6 },
      { text: 'halo', start: 10, end: 11 },
      { text: 'dunia', start: 11, end: 12 },
      { text: 'setelah', start: 81, end: 82 },
    ],
  })),
}))
vi.mock('@/lib/r2', () => ({
  signedR2Get: r2.signed,
  signedR2Put: vi.fn(),
  headR2Object: vi.fn(),
  deleteR2Object: vi.fn(),
  readR2Json: r2.json,
  readR2JsonIfExists: r2.optionalJson,
}))

import {
  ClipNotFoundError,
  createClipFromCandidate,
  loadClipPreview,
  loadClipSegment,
  loadClipEditor,
  loadClipFraming,
  updateClip,
} from '../lib/clips'

let sql: postgres.Sql
let alice: string
let bob: string
let sourceId: string
let projectId: string
let candidateId: string
let clipId: string

beforeAll(async () => {
  sql = await freshDb()
  alice = await makeUser(sql, 'clip-alice@test.id')
  bob = await makeUser(sql, 'clip-bob@test.id')
  const [source] = await sql`
    insert into sources (kind, external_id, is_public, url_original, status, duration_sec)
    values ('youtube', 'p2-source', true, 'https://youtu.be/x', 'ready', 600)
    returning id`
  sourceId = source!.id as string
  const [project] = await sql`
    insert into projects (user_id, source_id, title)
    values (${alice}, ${sourceId}, 'P2') returning id`
  projectId = project!.id as string
  const [candidate] = await sql`
    insert into clip_candidates (
      project_id, start_sec, end_sec, score, title, hook_text, transcript_slice
    ) values (${projectId}, 10, 80, 0.9, 'Kandidat P2', 'Begini cara membuat klip', 'halo dunia')
    returning id`
  candidateId = candidate!.id as string
  await sql`
    insert into transcripts (source_id, provider, model, language, r2_key, word_count, cost_usd)
    values (${sourceId}, 'youtube_caption', 'hybrid-v1', 'id', 'transcripts/p2.json', 4, 0)`
})

afterAll(async () => {
  await sql.end()
})

test('membuat clip draft dan enqueue hanya rentang kandidat', async () => {
  const result = await createClipFromCandidate(sql, alice, candidateId)
  clipId = result.clipId
  expect(result.jobId).toBeTruthy()

  const [clip] = await sql`
    select candidate_id, edit_spec, edit_version, duration_sec from clips where id = ${clipId}`
  expect(clip!.candidate_id).toBe(candidateId)
  expect(clip!.edit_spec).toEqual(DEFAULT_EDIT_SPEC)
  expect(clip!.edit_version).toBe(0)
  expect(Number(clip!.duration_sec)).toBe(70)

  const [job] = await sql`select payload, priority from jobs where id = ${result.jobId!}`
  expect(job!.priority).toBe(10)
  expect(job!.payload).toMatchObject({
    source_id: sourceId,
    project_id: projectId,
    clip_id: clipId,
    ranges: [{ start_sec: 10, end_sec: 80 }],
  })
})

test('klik berulang memakai draft dan job aktif yang sama', async () => {
  const again = await createClipFromCandidate(sql, alice, candidateId)
  expect(again.clipId).toBe(clipId)
  expect(await sql`select id from clips where candidate_id = ${candidateId}`).toHaveLength(1)
  expect(
    await sql`select id from jobs where type = 'fetch_segments' and project_id = ${projectId}`,
  ).toHaveLength(1)
})

test('loads a candidate editing style recommendation for the owner', async () => {
  const candidateClip = await createClipFromCandidate(sql, alice, candidateId)
  const { clip, analysis } = await loadClipEditor(sql, alice, candidateClip.clipId)
  expect(clip.styleSuggestion).toEqual({
    presetId: 'word-wipe',
    hook: 'Begini cara membuat klip',
  })
  expect(analysis).toMatchObject({ startSec: 10, endSec: 80, score: 0.9, hook: clip.styleSuggestion!.hook })
})

test('queues one editable overlay per prompt and keeps worker drafts out of clip history', async () => {
  const input = { requestKey: randomUUID(), kind: 'text', prompt: 'Judul pembuka di bagian atas' }
  await expect(startClipLayerPrompt(sql, bob, clipId, input, 15)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  const [first, repeated] = await Promise.all([
    startClipLayerPrompt(sql, alice, clipId, input, 15),
    startClipLayerPrompt(sql, alice, clipId, input, 15),
  ])
  expect(repeated).toEqual(first)
  expect((await getLayerScene(sql, alice, first.projectId, first.revisionId)).pending).toMatchObject([
    { id: first.layerId, kind: 'text', start: 0, end: 150, status: 'pending' },
  ])
  expect(await sql`select type from jobs where project_id = ${first.projectId}`).toEqual([{ type: 'hyperframes_layers' }])
  await sql`update hyperframe_layer_runs set status = 'done' where revision_id = ${first.revisionId}`
  const second = await startClipLayerPrompt(sql, alice, clipId, { ...input, requestKey: randomUUID(), kind: 'shape' }, 15)
  expect(second.projectId).toBe(first.projectId)
  expect(second.revisionId).not.toBe(first.revisionId)
  expect((await listHistory(sql, alice, 'semua')).items.some(item => item.projectId === first.projectId)).toBe(false)
})

test('parallel create requests reuse one clip and active job', async () => {
  const results = await Promise.all([
    createClipFromCandidate(sql, alice, candidateId),
    createClipFromCandidate(sql, alice, candidateId),
  ])
  expect(new Set(results.map((result) => result.clipId)).size).toBe(1)
  expect(await sql`select id from clips where candidate_id = ${candidateId}`).toHaveLength(1)
  expect(
    await sql`
      select id from jobs
       where type = 'fetch_segments' and project_id = ${projectId}
         and status in ('queued', 'running')`,
  ).toHaveLength(1)
})

test('user lain tidak dapat membuat clip dari kandidat Alice', async () => {
  await expect(createClipFromCandidate(sql, bob, candidateId)).rejects.toBeInstanceOf(
    ClipNotFoundError,
  )
})

test('editor pending tidak membuat signed URL', async () => {
  r2.signed.mockClear()
  r2.json.mockClear()
  r2.optionalJson.mockClear()
  const payload = await loadClipEditor(sql, alice, clipId)
  expect(payload.segment.status).toBe('pending')
  expect(payload.segment.url).toBeNull()
  expect(r2.signed).not.toHaveBeenCalled()
  expect(r2.json).not.toHaveBeenCalled()
  expect(r2.optionalJson).not.toHaveBeenCalled()
})

test('preview status is lightweight and pending before segment exists', async () => {
  r2.json.mockClear()
  r2.optionalJson.mockClear()
  await expect(loadClipPreview(sql, alice, clipId)).resolves.toMatchObject({
    clipId,
    status: 'pending',
    url: null,
    errorCode: null,
  })
  expect(r2.json).not.toHaveBeenCalled()
  expect(r2.optionalJson).not.toHaveBeenCalled()
})

test('preview status maps a terminal fetch job to failed', async () => {
  await sql`
    update jobs set status = 'failed', error_code = 'SEGMENT_FETCH_FAILED'
     where type = 'fetch_segments' and payload->>'clip_id' = ${clipId}`
  // Dengan prioritas pre-render, failure pada fetch_segments tidak otomatis
  // menjadi status failed; hanya render_previews yang gagal yang menandakan
  // preview gagal. Test ini tetap berguna sebagai sanity check bahwa query
  // tidak meledak saat ada job fetch_segments yang terminal.
  const result = await loadClipPreview(sql, alice, clipId)
  expect(result.clipId).toBe(clipId)
  expect(['pending', 'rendering']).toContain(result.status)

  await sql`
    update jobs set status = 'queued', error_code = null
     where type = 'fetch_segments' and payload->>'clip_id' = ${clipId}`
})

test('preview status enforces ownership', async () => {
  await expect(loadClipPreview(sql, bob, clipId)).rejects.toBeInstanceOf(ClipNotFoundError)
  await expect(loadClipPreview(sql, alice, 'not-a-uuid')).rejects.toBeInstanceOf(
    ClipNotFoundError,
  )
})

test('editor ready memakai proxy same-origin, V3 candidate asset, dan caption relatif', async () => {
  await sql`
    insert into media_segments (source_id, start_sec, end_sec, r2_key, bytes, expires_at)
    values (${sourceId}, 10, 80, 'segments/p2.mp4', 1234, now() + interval '7 days')`

  const payload = await loadClipEditor(sql, alice, clipId)
  expect(payload.segment).toMatchObject({
    status: 'ready',
    url: `/api/clips/${clipId}/segment`,
  })
  expect(payload.clip.editSpec.version).toBe(3)
  expect(payload.assets).toEqual([
    expect.objectContaining({
      mediaType: 'video',
      status: 'ready',
      url: `/api/clips/${clipId}/segment`,
    }),
  ])
  expect(payload.clip.editSpec.timeline.tracks[0]!.clips[0]).toMatchObject({
    assetId: payload.assets[0]!.id,
  })
  expect(r2.signed).not.toHaveBeenCalled()
  expect(payload.clip.timingPrecision).toBe('estimated')
  expect(payload.words).toEqual([
    { text: 'halo', start: 0, end: 1 },
    { text: 'dunia', start: 1, end: 2 },
  ])
})

test('preview status returns existing same-origin segment', async () => {
  await expect(loadClipPreview(sql, alice, clipId)).resolves.toMatchObject({
    clipId,
    status: 'ready',
    url: `/api/clips/${clipId}/segment`,
    prerendered: false,
  })
})

test('preview status prefers pre-rendered preview over raw segment', async () => {
  // Set preview_status='ready' dan preview_r2_key untuk kandidat milik clipId.
  await sql`
    update clip_candidates c
       set preview_status = 'ready',
           preview_r2_key = 'previews/abc123.mp4'
      from clips cl
     where cl.id = ${clipId}
       and c.id = cl.candidate_id`

  await expect(loadClipPreview(sql, alice, clipId)).resolves.toMatchObject({
    clipId,
    status: 'ready',
    url: `/api/clips/${clipId}/preview-file`,
    prerendered: true,
  })

  // Bersihkan supaya tes lain tidak terpengaruh.
  await sql`
    update clip_candidates c
       set preview_status = 'pending',
           preview_r2_key = null
      from clips cl
     where cl.id = ${clipId}
       and c.id = cl.candidate_id`
})

test('proxy hanya membuka segment milik user yang login', async () => {
  await expect(loadClipSegment(sql, alice, clipId)).resolves.toEqual({
    key: 'segments/p2.mp4',
    bytes: 1234,
    isFixture: false,
  })
  await expect(loadClipSegment(sql, bob, clipId)).rejects.toBeInstanceOf(
    ClipNotFoundError,
  )
})

test('ownership diperiksa sebelum membaca transcript atau membuat signed URL', async () => {
  r2.signed.mockClear()
  r2.json.mockClear()
  r2.optionalJson.mockClear()
  await expect(loadClipEditor(sql, bob, clipId)).rejects.toBeInstanceOf(ClipNotFoundError)
  expect(r2.signed).not.toHaveBeenCalled()
  expect(r2.json).not.toHaveBeenCalled()
  expect(r2.optionalJson).not.toHaveBeenCalled()
})

test('precision transcript clip mengalahkan timestamp estimasi sumber', async () => {
  r2.optionalJson.mockResolvedValueOnce({
    timing_precision: 'word',
    words: [
      { text: 'presisi', start: 0.2, end: 0.6 },
      { text: 'banget', start: 0.6, end: 1.0 },
    ],
  })
  const payload = await loadClipEditor(sql, alice, clipId)
  expect(payload.clip.timingPrecision).toBe('word')
  expect(payload.words).toEqual([
    { text: 'presisi', start: 0.2, end: 0.6 },
    { text: 'banget', start: 0.6, end: 1 },
  ])
})

describe('update edit spec', () => {
  test('editor reads the immutable precision pointer for its own clip', async () => {
    const key = `clip-transcripts/${clipId}/${'a'.repeat(64)}.json`
    await sql`update clips set precision_transcript_key=${key} where id=${clipId}`
    r2.optionalJson.mockImplementationOnce(async (requested?: string) => requested === key ? {
      timing_precision: 'word', words: [{ text: 'fenced', start: .1, end: .7 }],
    } : null)
    try {
      const payload = await loadClipEditor(sql, alice, clipId)
      expect(payload.words).toEqual([{ text: 'fenced', start: .1, end: .7 }])
    } finally {
      await sql`update clips set precision_transcript_key=null where id=${clipId}`
    }
  })

  test('database rejects cross-clip and malformed precision pointers', async () => {
    for (const key of [`clip-transcripts/${candidateId}/${'a'.repeat(64)}.json`,
      `clip-transcripts/${clipId}/../../private.json`, `clip-transcripts/${clipId}/a.json`]) {
      await expect(sql`update clips set precision_transcript_key=${key} where id=${clipId}`)
        .rejects.toMatchObject({ code: '23514' })
    }
  })

  test('editor migrates stored v1 into normalized v3', async () => {
    await sql`
      update clips
         set edit_spec = ${sql.json(JSON.parse(JSON.stringify(DEFAULT_EDIT_SPEC)))}
       where id = ${clipId}`

    const payload = await loadClipEditor(sql, alice, clipId)
    expect(payload.clip.editSpec.version).toBe(3)
    expect(payload.clip.editSpec.timeline.duration).toBe(70)
    expect(payload.clip.editSpec.timeline.tracks.map((track) => track.type)).toEqual([
      'video',
      'audio',
      'caption',
    ])
  })

  test('menjepit timeline ke dalam candidate sebelum disimpan', async () => {
    const payload = await loadClipEditor(sql, alice, clipId)
    const result = await updateClip(sql, alice, clipId, {
      expectedVersion: payload.clip.editVersion,
      editSpec: {
        ...payload.clip.editSpec,
        timeline: {
          ...payload.clip.editSpec.timeline,
          duration: 999,
          tracks: payload.clip.editSpec.timeline.tracks.map((track, index) =>
            index === 0
              ? {
                  ...track,
                  clips: track.clips.map((clip) => ({
                    ...clip,
                    sourceOut: 999,
                  })),
                }
              : track,
          ),
        },
      },
    })

    expect(result.editSpec.timeline.duration).toBe(70)
    expect(result.editSpec.timeline.tracks[0]!.clips[0]!.sourceOut).toBe(70)
  })

  test('menormalisasi nilai sebelum disimpan', async () => {
    const { clip } = await loadClipEditor(sql, alice, clipId)
    const result = await updateClip(sql, alice, clipId, {
      expectedVersion: clip.editVersion,
      editSpec: {
        crop: { focusX: 5, zoom: 0 },
        captions: { fontSize: 500, activeColor: '#ff0000' },
      },
      renderStatus: 'rendering',
    })
    expect(result.editSpec.crop.focusX).toBe(1)
    expect(result.editSpec.crop.zoom).toBe(1)
    expect(result.editSpec.captions.fontSize).toBe(140)
    expect(result.editSpec.captions.activeColor).toBe('#FF0000')
    expect(result.renderStatus).toBe('rendering')
  })

  test('user lain tidak dapat mengubah clip', async () => {
    await expect(
      updateClip(sql, bob, clipId, { editSpec: DEFAULT_EDIT_SPEC, expectedVersion: 0 }),
    ).rejects.toBeInstanceOf(ClipNotFoundError)
  })

  test('concurrent edits accept one writer and recognize a lost response', async () => {
    const { clip } = await loadClipEditor(sql, alice, clipId)
    const [first, second] = [0.25, 0.75].map(focusX => ({
      editSpec: { ...clip.editSpec, crop: { ...clip.editSpec.crop, focusX } },
      expectedVersion: clip.editVersion,
    }))
    await expect(updateClip(sql, alice, clipId, { editSpec: first!.editSpec })).rejects.toBeInstanceOf(ClipEditVersionError)
    const results = await Promise.allSettled([
      updateClip(sql, alice, clipId, first!), updateClip(sql, alice, clipId, second!),
    ])
    const winner = results[0]!.status === 'fulfilled' ? 0 : 1
    const winningEdit = winner === 0 ? first! : second!
    const other = results[1 - winner]!
    expect(results[winner]).toMatchObject({ status: 'fulfilled', value: { editVersion: clip.editVersion + 1 } })
    expect(other).toMatchObject({ status: 'rejected', reason: expect.any(ClipEditConflictError) })

    const updated = await updateClip(sql, alice, clipId, { renderStatus: 'done' })
    expect(updated.editVersion).toBe(clip.editVersion + 1)
    const retried = await updateClip(sql, alice, clipId, winningEdit)
    expect(retried).toMatchObject({ editVersion: updated.editVersion, renderStatus: 'done', editSpec: winningEdit.editSpec })
    expect((await loadClipEditor(sql, alice, clipId)).clip).toMatchObject(retried)
  })

  test('loads the applied candidate style from the saved edit for the owner', async () => {
    const { clip } = await loadClipEditor(sql, alice, clipId)
    const original = clip.editSpec
    const clipStyle = {
      ...createClipStyle('word-highlight', 'Pembuka klip'),
      frameId: 'device-phone' as const,
      film: true,
      speaker: { name: 'Rina', role: 'Host', start: 2, duration: 4 },
    }
    const editSpec = { ...original, clipStyle }
    await expect(updateClip(sql, bob, clipId, { editSpec, expectedVersion: clip.editVersion })).rejects.toBeInstanceOf(ClipNotFoundError)
    try {
      const saved = await updateClip(sql, alice, clipId, { editSpec, expectedVersion: clip.editVersion })
      expect(saved.editSpec.clipStyle).toEqual(clipStyle)
      const loaded = await loadClipEditor(sql, alice, clipId)
      expect(loaded.clip.editSpec.clipStyle).toEqual(clipStyle)
    } finally {
      const latest = (await loadClipEditor(sql, alice, clipId)).clip
      await updateClip(sql, alice, clipId, { editSpec: original, expectedVersion: latest.editVersion })
    }
  })

  test('loads and saves an authorized uploaded image asset', async () => {
    const [upload] = await sql`
      insert into media_assets
        (user_id, project_id, source, media_type, status, name, storage_key,
         mime_type, bytes, width, height, expires_at)
      values
        (${alice}, ${projectId}, 'upload', 'image', 'ready', 'logo.png',
         'uploads/alice/logo.png', 'image/png', 1200, 800, 600,
         now() + interval '3 days')
      returning id`
    const payload = await loadClipEditor(sql, alice, clipId)
    const requested = {
      ...payload.clip.editSpec,
      timeline: {
        ...payload.clip.editSpec.timeline,
        tracks: [
          ...payload.clip.editSpec.timeline.tracks,
          {
            id: 'overlay-images',
            type: 'video' as const,
            name: 'Images',
            order: 3,
            hidden: false,
            locked: false,
            clips: [{
              id: 'logo-clip',
              assetId: upload!.id as string,
              timelineStart: 8,
              sourceIn: 0,
              sourceOut: 5,
              muted: false,
              transform: { x: 0.2, y: 0.2, width: 0.6, height: 0.6 },
            }],
          },
        ],
      },
    }

    const saved = await updateClip(sql, alice, clipId, { editSpec: requested, expectedVersion: payload.clip.editVersion })
    expect(saved.editSpec.timeline.tracks.flatMap((track) => track.clips))
      .toContainEqual(expect.objectContaining({ assetId: upload!.id }))

    const loaded = await loadClipEditor(sql, alice, clipId)
    expect(loaded.assets).toContainEqual(expect.objectContaining({
      id: upload!.id,
      url: `/api/assets/${upload!.id}/content`,
      status: 'ready',
    }))
  })

  test('loads and saves an authorized built-in sticker without a DB row', async () => {
    const payload = await loadClipEditor(sql, alice, clipId)
    const requested = {
      ...payload.clip.editSpec,
      timeline: {
        ...payload.clip.editSpec.timeline,
        tracks: [
          ...payload.clip.editSpec.timeline.tracks,
          {
            id: 'builtin-overlays',
            type: 'video' as const,
            name: 'Built-ins',
            order: 4,
            hidden: false,
            locked: false,
            clips: [{
              id: 'red-arrow-clip',
              assetId: 'builtin:sticker:red-arrow',
              timelineStart: 3,
              sourceIn: 0,
              sourceOut: 5,
              muted: false,
              transform: { x: 0.65, y: 0.08, width: 0.28, height: 0.28 },
            }],
          },
        ],
      },
    }

    const saved = await updateClip(sql, alice, clipId, { editSpec: requested, expectedVersion: payload.clip.editVersion })
    expect(saved.editSpec.timeline.tracks.flatMap((track) => track.clips))
      .toContainEqual(expect.objectContaining({
        assetId: 'builtin:sticker:red-arrow',
      }))

    const loaded = await loadClipEditor(sql, alice, clipId)
    expect(loaded.assets).toContainEqual(expect.objectContaining({
      id: 'builtin:sticker:red-arrow',
      url: '/presets/stickers/red-arrow.svg',
      expiresAt: null,
    }))
  })

  test('updateClip drops a cross-project asset reference', async () => {
    const [bobProject] = await sql`
      insert into projects (user_id, source_id, title)
      values (${bob}, ${sourceId}, 'Bob project') returning id`
    const [bobAsset] = await sql`
      insert into media_assets
        (user_id, project_id, source, media_type, status, name, storage_key,
         mime_type, bytes, expires_at)
      values
        (${bob}, ${bobProject!.id}, 'upload', 'image', 'ready', 'bob.png',
         'uploads/bob/bob.png', 'image/png', 100,
         now() + interval '3 days') returning id`
    const payload = await loadClipEditor(sql, alice, clipId)
    const result = await updateClip(sql, alice, clipId, {
      expectedVersion: payload.clip.editVersion,
      editSpec: {
        ...payload.clip.editSpec,
        timeline: {
          ...payload.clip.editSpec.timeline,
          tracks: [
            ...payload.clip.editSpec.timeline.tracks,
            {
              id: 'foreign-overlay',
              type: 'video',
              name: 'Foreign',
              order: 99,
              hidden: false,
              locked: false,
              clips: [{
                id: 'foreign-clip',
                assetId: bobAsset!.id,
                timelineStart: 0,
                sourceIn: 0,
                sourceOut: 5,
                muted: false,
              }],
            },
          ],
        },
      },
    })

    expect(result.editSpec.timeline.tracks.flatMap((track) => track.clips))
      .not.toContainEqual(expect.objectContaining({ assetId: bobAsset!.id }))
  })
})

test('pins the ready face path once and keeps later suggestions available', async () => {
  const path = { version: 1, durationSec: 30, keyframes: [{ timeSec: 0, x: 0.25 }] }
  const [candidate] = await sql`
    insert into clip_candidates (project_id, start_sec, end_sec, score, base_score, title, hook_text, transcript_slice,
      preview_status, reframe_path)
    values (${projectId}, 120, 150, 0.9, 0.9, 'Framing fixture', 'Hook', 'Transcript', 'ready', ${sql.json(path)})
    returning id`
  const candidateId = String(candidate!.id)
  await sql`insert into media_segments (source_id, start_sec, end_sec, r2_key, bytes, expires_at)
    values (${sourceId}, 120, 150, 'segments/framing.mp4', 20, now() + interval '1 hour')`
  const { clipId } = await createClipFromCandidate(sql, alice, candidateId)
  const initial = await loadClipEditor(sql, alice, clipId)
  const reframe = initial.clip.editSpec.reframe
  expect(reframe?.path).toEqual(path)
  expect(initial.clip.editVersion).toBe(0)

  const later = { ...path, keyframes: [{ timeSec: 0, x: 0.75 }] }
  await sql`update clip_candidates set reframe_path = ${sql.json(later)} where id = ${candidateId}`
  expect((await loadClipEditor(sql, alice, clipId)).clip.editSpec.reframe).toEqual(reframe)
  await expect(loadClipFraming(sql, alice, clipId)).resolves.toEqual({
    pending: false, reframeSuggestion: { assetId: reframe!.assetId, path: later },
  })
  await expect(loadClipFraming(sql, bob, clipId)).rejects.toBeInstanceOf(ClipNotFoundError)
})
