import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type postgres from 'postgres'
import { freshDb, makeUser } from '../../../packages/db/test/helpers'
import { openHyperframeTimeline, appendHyperframeRevision } from '../lib/hyperframes/timeline'
import { loadClipEditor, updateClip } from '../lib/clips'
import { BUILTIN_MEDIA } from '../lib/builtinMedia'

let sql: postgres.Sql
let user: string
let project: string
beforeAll(async () => {
  sql = await freshDb(); user = await makeUser(sql, 'hf-timeline@example.test')
  const [row] = await sql`insert into projects (user_id, kind, title) values (${user}, 'hyperframes', 'Motion') returning id`
  project = String(row!.id)
  await sql`insert into hyperframe_projects (project_id) values (${project})`
}, 120_000)
afterAll(async () => { await sql?.end() })

async function readyRevision(number: number, width: number, height: number) {
  const revisionId = randomUUID()
  const key = `hyperframes/${user}/${project}/${revisionId}/video.mp4`
  await sql`insert into hyperframe_revisions (id, project_id, number, input, source_status, render_status, source_key, source_hash, poster_key, video_key, probe) values (${revisionId}, ${project}, ${number}, ${sql.json({ output: { width, height, fps: 30, duration: 15 } })}, 'ready', 'ready', ${key + '.json'}, ${'a'.repeat(64)}, ${key + '.png'}, ${key}, '{}')`
  await sql`insert into media_assets (user_id, project_id, revision_id, source, media_type, status, name, storage_key, mime_type, bytes, width, height, duration_sec, has_audio) values (${user}, ${project}, ${revisionId}, 'hyperframes', 'video', 'ready', ${`Revision ${number}`}, ${key}, 'video/mp4', 1024, ${width}, ${height}, 15, false)`
  return revisionId
}

test('reopening a generated timeline preserves edits after a newer revision exists', async () => {
  const first = await readyRevision(1, 1080, 1920)
  const opened = await openHyperframeTimeline(sql, user, project, first)
  const editor = await loadClipEditor(sql, user, opened.clipId)
  expect(editor.clip.candidateId).toBeNull()
  expect(editor.clip.layeredOrigin).toBe(false)
  expect(editor.words).toEqual([])
  expect(editor.assets[0]!.hasAudio).toBe(false)
  const edited = structuredClone(editor.clip.editSpec)
  edited.timeline.tracks[0]!.clips[0]!.sourceOut = 12
  const image = BUILTIN_MEDIA.find(asset => asset.mediaType === 'image')!
  const sound = BUILTIN_MEDIA.find(asset => asset.mediaType === 'audio')!
  edited.timeline.tracks.push({ id: 'overlay', name: 'My overlay', type: 'video', order: 3, hidden: false, locked: false, clips: [{ id: 'overlay-clip', assetId: image.id, timelineStart: 2, sourceIn: 0, sourceOut: 5, muted: false, transform: { x: 0.1, y: 0.15, width: 0.4, height: 0.4 } }] })
  edited.timeline.tracks[1]!.clips.push({ id: 'sound-clip', assetId: sound.id, timelineStart: 1, sourceIn: 0, sourceOut: Math.min(sound.duration ?? 2, 2), muted: false })
  await updateClip(sql, user, opened.clipId, { editSpec: edited, expectedVersion: editor.clip.editVersion })
  const [before] = await sql`select edit_spec, edit_version from clips where id = ${opened.clipId}`
  await updateClip(sql, user, opened.clipId, { renderStatus: 'done' })
  await readyRevision(2, 1920, 1080)
  expect(await openHyperframeTimeline(sql, user, project, first)).toEqual(opened)
  const [after] = await sql`select edit_spec, edit_version from clips where id = ${opened.clipId}`
  expect(after).toEqual(before)
  expect((await loadClipEditor(sql, user, opened.clipId)).clip.editSpec.timeline.duration).toBe(12)
}, 30_000)

test('explicit append is deduplicated and fits a different aspect without changing existing output', async () => {
  const portrait = await readyRevision(3, 1080, 1920)
  const landscape = await readyRevision(4, 1920, 1080)
  const { clipId } = await openHyperframeTimeline(sql, user, project, portrait)
  const before = await loadClipEditor(sql, user, clipId)
  const key = randomUUID()
  await appendHyperframeRevision(sql, user, project, clipId, landscape, key, before.clip.editVersion)
  await appendHyperframeRevision(sql, user, project, clipId, landscape, key, before.clip.editVersion)
  await expect(appendHyperframeRevision(sql, user, project, clipId, landscape, randomUUID(), before.clip.editVersion))
    .rejects.toMatchObject({ code: 'CLIP_EDIT_CONFLICT', status: 409 })
  await expect(updateClip(sql, user, clipId, { editSpec: before.clip.editSpec, expectedVersion: before.clip.editVersion }))
    .rejects.toMatchObject({ editVersion: before.clip.editVersion + 1 })
  const after = await loadClipEditor(sql, user, clipId)
  expect(after.clip.editVersion).toBe(before.clip.editVersion + 1)
  expect(after.clip.editSpec.output).toEqual(before.clip.editSpec.output)
  const track = after.clip.editSpec.timeline.tracks.find(track => track.id === after.clip.editSpec.timeline.primaryTrackId)!
  expect(track.clips).toHaveLength(2)
  expect(track.clips[0]).toEqual(before.clip.editSpec.timeline.tracks[0]!.clips[0])
  expect(track.clips[1]!.timelineStart).toBe(15)
  expect(track.clips[1]!.transform?.height).toBeCloseTo(0.31640625)
  expect(track.clips[1]!.fit).toBe('contain')
}, 30_000)

test('square timelines keep dimensions after save and reload', async () => {
  const square = await readyRevision(5, 1080, 1080)
  const { clipId } = await openHyperframeTimeline(sql, user, project, square)
  const editor = await loadClipEditor(sql, user, clipId)
  await updateClip(sql, user, clipId, { editSpec: editor.clip.editSpec, expectedVersion: editor.clip.editVersion })
  expect((await loadClipEditor(sql, user, clipId)).clip.editSpec.output).toEqual({ width: 1080, height: 1080, frameRate: 30 })
  await expect(openHyperframeTimeline(sql, randomUUID(), project, square)).rejects.toMatchObject({ code: 'NOT_FOUND' })
}, 30_000)
