import { afterAll, beforeAll, expect, test } from 'vitest'
import type postgres from 'postgres'
import { asUser, freshDb, makeUser } from './helpers'

let sql: postgres.Sql
beforeAll(async () => { sql = await freshDb() })
afterAll(async () => { await sql?.end() })

test('private egress stays unreadable even with generic browser table grants', async () => {
  const userId = await makeUser(sql, 'private-egress@test.id')
  const [job] = await sql`insert into jobs (type,payload,user_id) values ('ingest','{}',${userId}) returning id`
  await sql`insert into download_session_state (job_id,worker_id,fingerprints) values (${job!.id},'worker',${sql.json(['a'.repeat(64)])})`
  await sql`insert into download_worker_state (worker_id,fingerprint) values ('worker',${'a'.repeat(64)})`
  expect(await asUser(sql, userId, tx => tx`select * from download_session_state`)).toEqual([])
  expect(await asUser(sql, userId, tx => tx`select * from download_worker_state`)).toEqual([])
  const [publicJob] = await asUser(sql, userId, tx => tx`select * from jobs where id=${job!.id}`)
  expect(publicJob!.execution_meta).toEqual({})
  expect(JSON.stringify(publicJob)).not.toContain('a'.repeat(64))
  expect(await sql`select * from pg_publication_tables where tablename='download_session_state'`).toHaveLength(0)
  expect(await sql`select * from pg_publication_tables where tablename='download_worker_state'`).toHaveLength(0)
  await expect(asUser(sql, userId, tx => tx`insert into download_session_state (job_id,worker_id) values (${job!.id},'attacker')`)).rejects.toThrow(/row-level security/)
})

test('continuation and manual retry links cannot duplicate', async () => {
  const [parent] = await sql`insert into jobs (type,payload) values ('ingest','{}') returning id`
  await sql`insert into jobs (type,payload,continuation_of) values ('transcribe','{}',${parent!.id})`
  await expect(sql`insert into jobs (type,payload,continuation_of) values ('transcribe','{}',${parent!.id})`).rejects.toThrow(/duplicate key/)
  await sql`insert into jobs (type,payload,retry_of) values ('ingest','{}',${parent!.id})`
  await expect(sql`insert into jobs (type,payload,retry_of) values ('ingest','{}',${parent!.id})`).rejects.toThrow(/duplicate key/)
})

test('private history is capped and public metadata rejects secret fields', async () => {
  const [job] = await sql`insert into jobs (type,payload) values ('ingest','{}') returning id`
  await expect(sql`insert into download_session_state (job_id,worker_id,fingerprints) values (${job!.id},'worker',${sql.json(Array.from({length:7},(_,i)=>String(i).repeat(64)))})`).rejects.toThrow(/check constraint/)
  await expect(sql`update jobs set execution_meta='{"cookie":"secret"}' where id=${job!.id}`).rejects.toThrow(/check constraint/)
})
