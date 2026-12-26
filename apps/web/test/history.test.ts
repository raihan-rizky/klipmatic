import { randomUUID } from 'node:crypto'
import type { Sql } from 'postgres'
import { DEFAULT_EDIT_SPEC } from '@klipmatic/engine'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { freshDb, makeUser } from '../../../packages/db/test/helpers'
import { listCandidates } from '../lib/candidates'
import { ClipNotFoundError, createClipFromCandidate, loadClipPreview } from '../lib/clips'
import { listHistory, readAnalysisProgress } from '../lib/historyQueries'
import { promoteCandidateClip } from '../lib/hyperframes/promotion'

let db: Sql
let owner: string
let other: string
let analysis: string
let unrelated: string
let editor: string
let savedClip: string
let previewClip: string
let published: string
let legacy: string

beforeAll(async () => {
  db = await freshDb()
  owner = await makeUser(db, 'history-owner@example.test')
  other = await makeUser(db, 'history-other@example.test')
  const [source] = await db`insert into sources (kind, external_id, is_public, url_original, title)
    values ('youtube', 'shared-history', true, 'https://youtu.be/shared', 'Tutorial kamera') returning id`
  const [project] = await db`insert into projects (user_id, source_id, title)
    values (${owner}, ${source!.id}, 'https://youtu.be/shared?private=source-token') returning id`
  const [second] = await db`insert into projects (user_id, source_id, title)
    values (${other}, ${source!.id}, 'Analisis akun lain') returning id`
  analysis = String(project!.id)
  unrelated = String(second!.id)
  const candidates = await db`insert into clip_candidates
    (project_id, start_sec, end_sec, score, title, hook_text, transcript_slice, preview_status, preview_r2_key) values
    (${analysis}, 0, 10, 0.9, 'Pilih lensa', 'Hook', 'Transkrip', 'ready', 'previews/private.mp4'),
    (${analysis}, 12, 20, 0.8, 'Atur fokus', 'Hook', 'Transkrip', 'pending', null) returning id`
  const [draft] = await db`insert into clips (project_id, candidate_id, created_at, edit_spec)
    values (${analysis}, ${candidates[0]!.id}, '2025-04-17 08:00:00+00', ${db.json(JSON.parse(JSON.stringify({
      ...DEFAULT_EDIT_SPEC, crop: { ...DEFAULT_EDIT_SPEC.crop, focusX: 0.2 },
    })))}) returning id`
  const [preview] = await db`insert into clips (project_id, candidate_id, edit_spec)
    values (${analysis}, ${candidates[1]!.id}, ${db.json(JSON.parse(JSON.stringify(DEFAULT_EDIT_SPEC)))}) returning id`
  savedClip = String(draft!.id)
  previewClip = String(preview!.id)
  await db`insert into jobs (type, project_id, user_id, payload, status, progress)
    values ('render_previews', ${analysis}, ${owner}, '{}', 'running', 45)`

  const [motion] = await db`insert into projects (user_id, kind, title)
    values (${owner}, 'hyperframes', 'Untitled motion') returning id`
  editor = String(motion!.id)
  await db`insert into hyperframe_projects (project_id, draft, draft_version)
    values (${editor}, ${db.json({ prompt: 'Judul pembuka\nCatatan produksi' })}, 1)`
  const [revision] = await db`insert into hyperframe_revisions
    (project_id, number, input, source_status, source_key, source_hash, poster_key, render_status, video_key, probe)
    values (${editor}, 1, '{}', 'ready', 'legacy/private.html', 'hash', 'legacy/private.webp', 'ready',
      'legacy/private.mp4', '{"width":720,"height":1280}') returning id`
  legacy = String(revision!.id)
  published = randomUUID()
  const hash = 'a'.repeat(64)
  await db`insert into hyperframe_exports
    (id, project_id, user_id, revision_id, kind, label, snapshot, content_hash, status, video_key, bytes, sha256, probe, completed_at)
    values (${published}, ${editor}, ${owner}, ${legacy}, 'layers', 'Video jadi', '{}', ${hash},
      'ready', 'exports/private.mp4', 500, ${hash}, '{"width":1080,"height":1920}', now())`
  await db`insert into hyperframe_exports
    (id, project_id, user_id, revision_id, kind, label, snapshot, content_hash, status)
    values (${randomUUID()}, ${editor}, ${owner}, ${legacy}, 'layers', 'Upload belum selesai', '{}', ${'b'.repeat(64)}, 'uploading')`
}, 60_000)

afterAll(async () => { await db?.end() })

test('shows candidates as saved while previews are being rendered', async () => {
  const page = await listHistory(db, owner, 'analisis')
  expect(page.items).toMatchObject([{ kind: 'analysis', id: analysis, title: 'Tutorial kamera' }])
  const result = await readAnalysisProgress(db, owner, [analysis, unrelated])
  expect(result).toMatchObject([{
    projectId: analysis, stage: 'render_previews', status: 'running', progress: 45,
    candidateCount: 2, readyPreviewCount: 1,
  }])
  expect(JSON.stringify(page)).not.toContain('source-token')
})

test('shows the provider of a private social video without exposing the share link', async () => {
  const viewer = await makeUser(db, 'social-history@example.test')
  const [source] = await db`insert into sources (kind, external_id, is_public, owner_user_id, url_original)
    values ('other', 'facebook:short:fb.watch/private-token', false, ${viewer}, 'https://fb.watch/private-token/') returning id`
  await db`insert into projects (user_id, source_id, title)
    values (${viewer}, ${source!.id}, 'https://fb.watch/private-token/')`
  const page = await listHistory(db, viewer, 'analisis')
  expect(page.items).toMatchObject([{ kind: 'analysis', platform: 'Facebook', title: 'Video Facebook' }])
  expect(JSON.stringify(page)).not.toContain('private-token')
})

test('shows saved clip work and existing HyperFrames projects in the editor view', async () => {
  const page = await listHistory(db, owner, 'editor')
  expect(page.items).toEqual([
    expect.objectContaining({ kind: 'editor', id: editor, title: 'Judul pembuka', href: expect.stringContaining(`project=${editor}`) }),
    expect.objectContaining({ kind: 'clip', id: savedClip, href: `/editor?clip=${savedClip}`, activityAt: '2025-04-17T08:00:00.000Z' }),
  ])
  expect(page.items.map(item => item.id)).not.toContain(previewClip)
})

test('promoted candidates appear once as the canonical Hyperframes editor', async () => {
  const viewer = await makeUser(db, 'history-promoted@example.test')
  const [source] = await db`insert into sources (kind, external_id, is_public, url_original, title)
    values ('youtube', ${'promoted-history-' + randomUUID()}, true, 'https://youtu.be/promoted', 'Promoted source') returning id`
  const [clipper] = await db`insert into projects (user_id, source_id, title)
    values (${viewer}, ${source!.id}, 'Promoted analysis') returning id`
  const [promotedCandidate, plainCandidate] = await db`insert into clip_candidates
    (project_id, start_sec, end_sec, score, title, hook_text, transcript_slice)
    values (${clipper!.id}, 0, 10, 0.9, 'Promoted candidate', 'Hook', 'Transcript'),
      (${clipper!.id}, 12, 22, 0.8, 'Unpromoted candidate', 'Hook', 'Transcript') returning id`
  const [promotedClip] = await db`insert into clips (project_id, candidate_id, edit_spec, updated_at)
    values (${clipper!.id}, ${promotedCandidate!.id}, ${db.json(JSON.parse(JSON.stringify(DEFAULT_EDIT_SPEC)))}, '2025-05-01 09:00:00+00') returning id`
  const [unpromotedClip] = await db`insert into clips (project_id, candidate_id, edit_spec, updated_at)
    values (${clipper!.id}, ${plainCandidate!.id}, ${db.json(JSON.parse(JSON.stringify({
      ...DEFAULT_EDIT_SPEC, crop: { ...DEFAULT_EDIT_SPEC.crop, focusX: 0.3 },
    })))}, '2025-05-01 08:00:00+00') returning id`
  const promoted = await promoteCandidateClip(db, viewer, String(promotedClip!.id), randomUUID())
  await db`update hyperframe_projects set updated_at = '2025-05-01 07:00:00+00' where project_id = ${promoted.projectId}`
  await db`update hyperframe_revisions set updated_at = '2025-05-01 07:30:00+00' where id = ${promoted.revisionId}`

  const page = await listHistory(db, viewer, 'editor')
  expect(page.items.filter(item => item.kind === 'editor')).toEqual([
    expect.objectContaining({
      projectId: promoted.projectId,
      href: `/editor?project=${promoted.projectId}&revision=${promoted.revisionId}`,
      activityAt: '2025-05-01T09:00:00.000Z',
    }),
  ])
  expect(page.items.filter(item => item.kind === 'clip')).toEqual([
    expect.objectContaining({ id: String(unpromotedClip!.id), kind: 'clip' }),
  ])
  expect(page.items.map(item => item.id)).not.toContain(String(promotedClip!.id))
})

test('resumes the last saved scene while giving active generation priority', async () => {
  const artist = await makeUser(db, 'history-revisions@example.test')
  const [project] = await db`insert into projects (user_id, kind, title)
    values (${artist}, 'hyperframes', 'Komposisi') returning id`
  const id = String(project!.id)
  await db`insert into hyperframe_projects (project_id, updated_at) values (${id}, '2025-04-18 08:00:00+00')`
  const [earlier, selected] = await db`insert into hyperframe_revisions (project_id, number, input)
    values (${id}, 1, '{}'), (${id}, 2, '{}') returning id`
  await db`insert into hyperframe_layer_scenes (revision_id, project_id, document, edit_version, updated_at) values
    (${earlier!.id}, ${id}, '{}', 2, '2025-04-19 08:00:00+00'),
    (${selected!.id}, ${id}, '{}', 0, '2025-04-20 08:00:00+00')`
  await db`update hyperframe_projects set selected_revision_id = ${selected!.id} where project_id = ${id}`

  expect((await listHistory(db, artist, 'editor')).items).toMatchObject([{
    kind: 'editor', revision: 1, status: 'ready', activityAt: '2025-04-19T08:00:00.000Z',
    href: `/editor?project=${id}&revision=${earlier!.id}`,
  }])

  await db`update hyperframe_projects set active_revision_id = ${selected!.id} where project_id = ${id}`
  await db`update hyperframe_layer_scenes set state = 'generating' where revision_id = ${selected!.id}`
  expect((await listHistory(db, artist, 'editor')).items).toMatchObject([{
    kind: 'editor', revision: 2, status: 'working', href: `/editor?project=${id}&revision=${selected!.id}`,
  }])

  await db`update hyperframe_projects set active_revision_id = null, updated_at = '2025-04-21 08:00:00+00' where project_id = ${id}`
  expect((await listHistory(db, artist, 'editor')).items).toMatchObject([{
    kind: 'editor', revision: 2, activityAt: '2025-04-21T08:00:00.000Z',
  }])
})

test('shows only published videos and keeps playback and download owner-scoped', async () => {
  const page = await listHistory(db, owner, 'video')
  expect(page.items).toHaveLength(2)
  expect(page.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'video', id: published,
      videoUrl: `/api/hyperframes/projects/${editor}/exports/${published}/video`,
      downloadUrl: `/api/hyperframes/projects/${editor}/exports/${published}/download` }),
    expect.objectContaining({ kind: 'video', id: legacy,
      videoUrl: `/api/hyperframes/projects/${editor}/revisions/${legacy}/video` }),
  ]))
  expect(JSON.stringify(page)).not.toContain('private.mp4')
  const otherItems = (await listHistory(db, other, 'semua')).items
  expect(otherItems.map(item => item.id)).toEqual([unrelated])
})

test('resumes a history page without skipping entries with the same timestamp', async () => {
  const viewer = await makeUser(db, 'history-paging@example.test')
  const [source] = await db`select id from sources where external_id='shared-history'`
  await db`insert into projects (user_id, source_id, title, created_at)
    select ${viewer}, ${source!.id}, 'Video', '2026-12-16 12:00:00.718432+00'::timestamptz
    from generate_series(1, 24)`
  const first = await listHistory(db, viewer, 'semua')
  const next = await listHistory(db, viewer, 'semua', first.nextCursor!)
  expect(first.items).toHaveLength(20)
  expect(next.items).toHaveLength(4)
  expect(new Set([...first.items, ...next.items].map(item => item.id)).size).toBe(24)
  expect(next.nextCursor).toBeNull()
  expect((await listHistory(db, viewer, 'semua', 'invalid-cursor')).items).toEqual(first.items)
})

test('reopens the requested saved draft and prepares its expired media', async () => {
  const [row] = await db`select candidate_id, edit_spec from clips where id = ${savedClip}`
  const candidateId = String(row!.candidate_id)
  await db`insert into clips (project_id, candidate_id, edit_spec, created_at, updated_at)
    values (${analysis}, ${candidateId}, '{}', now() + interval '1 second', now() + interval '1 second')`
  const [newerDraft] = await db`insert into clips (project_id, candidate_id, edit_spec, updated_at)
    values (${analysis}, ${candidateId}, ${db.json(row!.edit_spec)}, now()) returning id`
  expect((await listCandidates(db, owner, analysis))[0]?.savedClipId).toBe(newerDraft!.id)

  await expect(createClipFromCandidate(db, other, candidateId, savedClip)).rejects.toBeInstanceOf(ClipNotFoundError)
  await expect(createClipFromCandidate(db, owner, candidateId, previewClip)).rejects.toBeInstanceOf(ClipNotFoundError)
  const reopened = await createClipFromCandidate(db, owner, candidateId, savedClip)
  expect(reopened.clipId).toBe(savedClip)
  const [job] = await db`select payload from jobs where id = ${reopened.jobId}`
  expect(job!.payload.clip_id).toBe(savedClip)
  const [draft] = await db`select edit_spec from clips where id = ${savedClip}`
  expect(draft!.edit_spec).toEqual(row!.edit_spec)
})

test('source-segment preview recovery can bypass a stale pre-rendered file', async () => {
  const [row] = await db`select p.source_id, c.start_sec, c.end_sec from clips cl
    join clip_candidates c on c.id = cl.candidate_id join projects p on p.id = cl.project_id
    where cl.id = ${savedClip}`
  await db`insert into media_segments (source_id, start_sec, end_sec, r2_key, bytes, expires_at)
    values (${row!.source_id}, ${row!.start_sec}, ${row!.end_sec}, 'segments/fresh.mp4', 128, now() + interval '1 day')`
  await expect(loadClipPreview(db, owner, savedClip)).resolves.toMatchObject({ prerendered: true })
  await expect(loadClipPreview(db, owner, savedClip, true)).resolves.toMatchObject({
    url: '/api/clips/' + savedClip + '/segment', status: 'ready', prerendered: false,
  })
})
