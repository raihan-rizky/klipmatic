import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type postgres from 'postgres'
import { freshDb, makeUser } from '../../../packages/db/test/helpers'
import { ClipSubmissionConflictError, createProjectFromUrl } from '../lib/createProject'

let sql: postgres.Sql
let userId: string

beforeAll(async () => {
  sql = await freshDb()
  userId = await makeUser(sql, 'user@test.id')
})
afterAll(async () => {
  await sql.end()
})

const URL_A = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
const URL_A_ALT = 'https://youtu.be/dQw4w9WgXcQ?t=10'

test('membuat source, project, dan job ingest', async () => {
  const { projectId, jobId } = await createProjectFromUrl(sql, userId, URL_A)

  const [job] = await sql`select type, status, payload, user_id from jobs where id = ${jobId}`
  expect(job!.type).toBe('ingest')
  expect(job!.status).toBe('queued')
  expect(job!.payload).toMatchObject({ project_id: projectId })

  const [src] = await sql`
    select s.kind, s.external_id, s.is_public
      from projects p join sources s on s.id = p.source_id
     where p.id = ${projectId}`
  expect(src).toMatchObject({ kind: 'youtube', external_id: 'dQw4w9WgXcQ', is_public: false })
})

test('payload tersimpan sebagai objek jsonb, bukan string scalar', async () => {
  // Worker Python membaca payload["source_id"]. Bila nilainya ter-encode
  // ganda, yang tersimpan adalah string scalar JSON dan worker menerima str
  // alih-alih dict. Operator ->> mengembalikan null pada string scalar,
  // sehingga asersi ini membedakan keduanya.
  const { projectId, jobId } = await createProjectFromUrl(
    sql,
    userId,
    'https://youtu.be/bbbbbbbbbbb',
  )
  const [row] = await sql`
    select jsonb_typeof(payload) as kind,
           payload->>'source_id' as source_id,
           payload->>'project_id' as project_id
      from jobs where id = ${jobId}`
  expect(row!.kind).toBe('object')
  expect(row!.source_id).toMatch(/^[0-9a-f-]{36}$/)
  expect(row!.project_id).toBe(projectId)
})

test('sumber dibuat privat dulu; promosi ke publik tugas handler ingest', async () => {
  const { projectId } = await createProjectFromUrl(sql, userId, URL_A_ALT)
  const [src] = await sql`
    select s.is_public, s.owner_user_id
      from projects p join sources s on s.id = p.source_id
     where p.id = ${projectId}`
  expect(src!.is_public).toBe(false)
  expect(src!.owner_user_id).toBe(userId)
})

test('URL varian memakai ulang baris sumber privat yang sama', async () => {
  const a = await createProjectFromUrl(sql, userId, URL_A)
  const b = await createProjectFromUrl(sql, userId, URL_A_ALT)
  const rows = await sql`
    select distinct p.source_id from projects p where p.id in (${a.projectId}, ${b.projectId})`
  expect(rows).toHaveLength(1)
})

test('stores a clean TikTok share URL and replays its receipt without queueing another ingest', async () => {
  const key = randomUUID()
  const message = 'Lihat video ini https://vt.tiktok.com/ZSabc12/?tracking=123'
  const first = await createProjectFromUrl(sql, userId, message, key)
  expect(await createProjectFromUrl(sql, userId, message, key)).toEqual(first)
  const rows = await sql`
    select s.kind, s.url_original, s.is_public, j.id from projects p
      join sources s on p.source_id=s.id join jobs j on j.project_id=p.id
    where p.id=${first.projectId} and j.type='ingest'`
  expect(rows).toEqual([{
    kind: 'tiktok', url_original: 'https://vt.tiktok.com/ZSabc12/', is_public: false, id: first.jobId,
  }])
})

test('URL tidak didukung ditolak sebelum menyentuh database', async () => {
  const before = await sql`select count(*)::int as n from sources`
  await expect(createProjectFromUrl(sql, userId, 'https://example.com/x.mp4')).rejects.toThrow()
  const after = await sql`select count(*)::int as n from sources`
  expect(after[0]!.n).toBe(before[0]!.n)
})

test('concurrent submissions and a later retry share one project and one ingest job', async () => {
  const owner = await makeUser(sql, 'submission-retry@test.id')
  const key = randomUUID()
  const [first, concurrent] = await Promise.all([
    createProjectFromUrl(sql, owner, URL_A, key),
    createProjectFromUrl(sql, owner, URL_A, key),
  ])

  expect(concurrent).toEqual(first)
  expect(await createProjectFromUrl(sql, owner, URL_A, key)).toEqual(first)
  const projects = await sql`select id from projects where user_id = ${owner}`
  const jobs = await sql`select id, project_id from jobs where user_id = ${owner} and type = 'ingest'`
  expect(projects).toEqual([{ id: first.projectId }])
  expect(jobs).toEqual([{ id: first.jobId, project_id: first.projectId }])
})

test('rejects URL changes for the same owner and allows a new analysis with a fresh key', async () => {
  const key = randomUUID()
  const first = await createProjectFromUrl(sql, userId, URL_A, key)
  await expect(createProjectFromUrl(sql, userId, URL_A_ALT, key)).rejects.toBeInstanceOf(ClipSubmissionConflictError)
  expect(await createProjectFromUrl(sql, userId, URL_A, key)).toEqual(first)

  const second = await createProjectFromUrl(sql, userId, URL_A, randomUUID())
  expect(second.projectId).not.toBe(first.projectId)
  expect(second.jobId).not.toBe(first.jobId)

  const anotherUser = await makeUser(sql, 'submission-owner@test.id')
  const other = await createProjectFromUrl(sql, anotherUser, URL_A_ALT, key)
  expect(other.projectId).not.toBe(first.projectId)
  expect(other.jobId).not.toBe(first.jobId)
})

test('rolls back the reserved key when the submission fails', async () => {
  const key = randomUUID()
  await expect(createProjectFromUrl(sql, userId, 'https://example.com/x.mp4', key)).rejects.toMatchObject({
    code: 'SOURCE_UNSUPPORTED',
  })
  const accepted = await createProjectFromUrl(sql, userId, URL_A, key)
  expect(await createProjectFromUrl(sql, userId, URL_A, key)).toEqual(accepted)
})
