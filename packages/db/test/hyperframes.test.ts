import { afterAll, beforeAll, expect, test } from 'vitest'
import type postgres from 'postgres'
import { freshDb, makeUser, asUser } from './helpers'

let sql: postgres.Sql
let owner: string
let stranger: string
let project: string
beforeAll(async () => {
  sql = await freshDb()
  owner = await makeUser(sql, 'hyperframes-owner@example.test')
  stranger = await makeUser(sql, 'hyperframes-stranger@example.test')
  const [row] = await sql`insert into projects (user_id, kind, title) values (${owner}, 'hyperframes', 'Motion') returning id`
  project = row!.id
  await sql`insert into hyperframe_projects (project_id) values (${project})`
}, 120_000)
afterAll(async () => { await sql?.end() })

test('only a Hyperframes project can omit its source', async () => {
  await expect(sql`insert into projects (user_id, title) values (${owner}, 'Missing source')`).rejects.toThrow()
  expect((await sql`select source_id from projects where id = ${project}`)[0]!.source_id).toBeNull()
})

test('revision parent and generated asset provenance stay in their project', async () => {
  const [revision] = await sql`insert into hyperframe_revisions (project_id, number, input) values (${project}, 1, '{}') returning id`
  const [other] = await sql`insert into projects (user_id, kind, title) values (${owner}, 'hyperframes', 'Another') returning id`
  await sql`insert into hyperframe_projects (project_id) values (${other!.id})`
  await expect(sql`insert into hyperframe_revisions (project_id, number, input, parent_revision_id) values (${other!.id}, 1, '{}', ${revision!.id})`).rejects.toThrow()
  await expect(sql`insert into media_assets (user_id, project_id, source, media_type, status, name, storage_key, mime_type, revision_id) values (${owner}, ${other!.id}, 'hyperframes', 'video', 'ready', 'Wrong project', 'wrong/video.mp4', 'video/mp4', ${revision!.id})`).rejects.toThrow()
  await expect(sql`insert into media_assets (user_id, project_id, source, media_type, status, name, storage_key, mime_type, revision_id) values (${stranger}, ${project}, 'hyperframes', 'video', 'ready', 'Wrong owner', 'wrong/owner.mp4', 'video/mp4', ${revision!.id})`).rejects.toThrow()
  await expect(sql`insert into media_assets (user_id, project_id, source, media_type, status, name, storage_key, mime_type) values (${owner}, ${project}, 'hyperframes', 'video', 'ready', 'No revision', 'wrong/no-revision.mp4', 'video/mp4')`).rejects.toThrow()
})

test('revision inputs are immutable and owner policies hide other projects', async () => {
  const [revision] = await sql`insert into hyperframe_revisions (project_id, number, input) values (${project}, 2, '{"prompt":"First"}') returning id`
  await expect(sql`update hyperframe_revisions set input = '{"prompt":"Changed"}' where id = ${revision!.id}`).rejects.toThrow()
  expect(await asUser(sql, stranger, tx => tx`select id from hyperframe_revisions where project_id = ${project}`)).toHaveLength(0)
  expect(await asUser(sql, owner, tx => tx`select id from hyperframe_revisions where project_id = ${project}`)).toHaveLength(2)
})

test('deletion leaves durable cleanup instructions after revision cascade', async () => {
  const [row] = await sql`insert into projects (user_id, kind, title) values (${owner}, 'hyperframes', 'Delete me') returning id`
  await sql`insert into hyperframe_projects (project_id) values (${row!.id})`
  await sql`insert into hyperframe_artifact_gc (object_key, project_id, delete_after) values ('hyperframes/delete/source.json', ${row!.id}, null)`
  await sql`delete from projects where id = ${row!.id}`
  const [tombstone] = await sql`select delete_after from hyperframe_artifact_gc where object_key = 'hyperframes/delete/source.json'`
  expect(tombstone!.delete_after).toBeInstanceOf(Date)
})
