import { readFileSync } from 'node:fs'
import { afterEach, expect, test } from 'vitest'
import type postgres from 'postgres'
import { asUser, freshDb, makeUser } from './helpers'

let sql: postgres.Sql | undefined
afterEach(async () => { await sql?.end() })

test('refreshing policies preserves existing projects and closes cross-owner access', async () => {
  sql = await freshDb()
  const owner = await makeUser(sql, 'policy-owner@test.local')
  const outsider = await makeUser(sql, 'policy-outsider@test.local')
  const [project] = await sql`insert into projects (user_id, kind, title) values (${owner}, 'hyperframes', 'Policy refresh') returning id`
  await sql`insert into hyperframe_projects (project_id) values (${project!.id})`
  await sql.unsafe('alter table hyperframe_projects disable row level security')
  const policySql = readFileSync(new URL('../sql/900_rls.sql', import.meta.url), 'utf8')

  await sql.begin(async (transaction) => { await transaction.unsafe(policySql) })
  await sql.begin(async (transaction) => { await transaction.unsafe(policySql) })

  const ownerRows = await asUser(sql, owner, async (transaction) => transaction`select project_id from hyperframe_projects`)
  const outsiderRows = await asUser(sql, outsider, async (transaction) => transaction`select project_id from hyperframe_projects`)
  expect(ownerRows.map((row) => row.project_id)).toEqual([project!.id])
  expect(outsiderRows).toHaveLength(0)
  const [security] = await sql`select relrowsecurity from pg_class where oid = 'hyperframe_projects'::regclass`
  expect(security!.relrowsecurity).toBe(true)
})
