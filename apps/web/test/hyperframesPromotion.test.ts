import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type postgres from 'postgres'
import { freshDb, makeUser } from '../../../packages/db/test/helpers'
import { createClipFromCandidate } from '../lib/clips'
import { promoteCandidateClip } from '../lib/hyperframes/promotion'

let sql: postgres.Sql
let alice: string
let bob: string
let sourceId: string

beforeAll(async () => {
  sql = await freshDb()
  alice = await makeUser(sql, 'promotion-alice@example.test')
  bob = await makeUser(sql, 'promotion-bob@example.test')
  const [source] = await sql`
    insert into sources (kind, external_id, is_public, url_original, status, duration_sec)
    values ('youtube', ${'promotion-source-' + randomUUID()}, true, 'https://youtu.be/promotion', 'ready', 120)
    returning id`
  sourceId = String(source!.id)
})

afterAll(async () => {
  await sql?.end()
})

async function candidateClip(userId = alice, title = 'Candidate promotion') {
  const [project] = await sql`
    insert into projects (user_id, source_id, title)
    values (${userId}, ${sourceId}, ${title}) returning id`
  const [candidate] = await sql`
    insert into clip_candidates (
      project_id, start_sec, end_sec, score, title, hook_text, transcript_slice
    ) values (${project!.id}, 10, 30, 0.9, ${title}, 'Hook', 'Transcript')
    returning id`
  return (await createClipFromCandidate(sql, userId, String(candidate!.id))).clipId
}

test('creates one pending imported revision for an owned candidate clip', async () => {
  const clipId = await candidateClip()
  const result = await promoteCandidateClip(sql, alice, clipId, randomUUID())

  expect(result).toMatchObject({ clipId, created: true })
  const [project] = await sql`select kind, title from projects where id = ${result.projectId}`
  expect(project).toEqual({ kind: 'hyperframes', title: 'Candidate promotion' })
  const [wrapper] = await sql`
    select h.selected_revision_id, h.active_revision_id, r.number, r.imported_clip_id,
      r.source_status, r.render_status, r.source_key, r.source_hash, r.poster_key, r.video_key
    from hyperframe_projects h
    join hyperframe_revisions r on r.id = h.selected_revision_id
    where h.project_id = ${result.projectId} and r.id = ${result.revisionId}`
  expect(wrapper).toMatchObject({
    selected_revision_id: result.revisionId,
    active_revision_id: null,
    number: 1,
    imported_clip_id: clipId,
    source_status: 'pending',
    render_status: 'pending',
    source_key: null,
    source_hash: null,
    poster_key: null,
    video_key: null,
  })
  expect(await sql`select id from jobs where project_id = ${result.projectId}`).toHaveLength(0)
})

test('reuses the request result without inserting another project or revision', async () => {
  const clipId = await candidateClip()
  const requestKey = randomUUID()
  const first = await promoteCandidateClip(sql, alice, clipId, requestKey)
  const second = await promoteCandidateClip(sql, alice, clipId, requestKey)

  expect(first.created).toBe(true)
  expect(second).toEqual({ ...first, created: false })
  expect(await sql`select id from hyperframe_revisions where imported_clip_id = ${clipId}`).toHaveLength(1)
  expect(await sql`select id from projects where user_id = ${alice} and kind = 'hyperframes'`).toHaveLength(2)
})

test('parallel promotion with different request keys returns one wrapper', async () => {
  const clipId = await candidateClip()
  const [first, second] = await Promise.all([
    promoteCandidateClip(sql, alice, clipId, randomUUID()),
    promoteCandidateClip(sql, alice, clipId, randomUUID()),
  ])

  expect(first.projectId).toBe(second.projectId)
  expect(first.revisionId).toBe(second.revisionId)
  expect(new Set([first.created, second.created])).toEqual(new Set([true, false]))
  expect(await sql`select id from hyperframe_revisions where imported_clip_id = ${clipId}`).toHaveLength(1)
})

test('rejects a clip owned by another user without creating Hyperframes rows', async () => {
  const clipId = await candidateClip(alice, 'Private candidate')
  const before = await sql`select id from projects where kind = 'hyperframes'`

  await expect(promoteCandidateClip(sql, bob, clipId, randomUUID())).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(await sql`select id from projects where kind = 'hyperframes'`).toEqual(before)
})

test('rejects a generated clip and a non-candidate clip', async () => {
  const [hyperframes] = await sql`
    insert into projects (user_id, kind, title) values (${alice}, 'hyperframes', 'Generated project') returning id`
  await sql`insert into hyperframe_projects (project_id) values (${hyperframes!.id})`
  const [revision] = await sql`
    insert into hyperframe_revisions (project_id, number, input, source_status, source_key, source_hash, poster_key)
    values (${hyperframes!.id}, 1, '{}', 'ready', 'source.json', ${'a'.repeat(64)}, 'poster.png') returning id`
  const [generated] = await sql`
    insert into clips (project_id, origin_revision_id, edit_spec, duration_sec)
    values (${hyperframes!.id}, ${revision!.id}, '{}', 10) returning id`
  const [clipper] = await sql`
    insert into projects (user_id, source_id, title) values (${alice}, ${sourceId}, 'No candidate') returning id`
  const [plain] = await sql`insert into clips (project_id, edit_spec) values (${clipper!.id}, '{}') returning id`

  await expect(promoteCandidateClip(sql, alice, String(generated!.id), randomUUID())).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(promoteCandidateClip(sql, alice, String(plain!.id), randomUUID())).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('does not enqueue a worker job or create Hyperframes media artifacts', async () => {
  const clipId = await candidateClip()
  const [before] = await sql`select edit_spec, edit_version from clips where id = ${clipId}`
  const result = await promoteCandidateClip(sql, alice, clipId, randomUUID())

  expect(await sql`select id from jobs where project_id = ${result.projectId}`).toHaveLength(0)
  expect(await sql`select id from media_assets where project_id = ${result.projectId}`).toHaveLength(0)
  const [clip] = await sql`select edit_spec, edit_version from clips where id = ${clipId}`
  expect(clip).toEqual(before)
})
