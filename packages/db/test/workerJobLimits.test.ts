import { afterAll, beforeAll, expect, test } from 'vitest'
import { freshDb } from './helpers'

let sql: Awaited<ReturnType<typeof freshDb>>

beforeAll(async () => { sql = await freshDb() }, 120_000)
afterAll(async () => { await sql?.end() })

test('capacity and competing claims use the same per-type override', async () => {
  await sql`insert into jobs (type, payload) select 'fetch_segments', '{}'::jsonb from generate_series(1, 6)`
  for (const lane of ['a', 'b', 'c', 'd', 'e']) {
    await sql`select report_worker_capacity(${lane}, array['fetch_segments'], null, true)`
  }
  const available = async () => (await sql`select * from worker_availability('fetch_segments')`)[0]
  const claim = (lane: string) => sql`select id from claim_worker_job(${lane}, array['fetch_segments'])`

  expect(await available()).toMatchObject({ available: 3, active_count: 0 })
  await sql`insert into worker_job_limits (job_type, max_active) values ('fetch_segments', 4)`
  expect(await available()).toMatchObject({ available: 4, active_count: 0 })
  for (const lane of ['a', 'b', 'c']) expect(await claim(lane)).toHaveLength(1)
  expect(await available()).toMatchObject({ available: 1, active_count: 3 })

  const results = await Promise.all([claim('d'), claim('e')])
  expect(results.flat()).toHaveLength(1)
  expect(await available()).toMatchObject({ available: 0, active_count: 4, state: 'busy' })

  await sql`update worker_job_limits set max_active = 2 where job_type = 'fetch_segments'`
  await sql`update jobs set status = 'done' where locked_by in ('a', 'b')`
  expect(await claim('a')).toHaveLength(0)
  expect(await available()).toMatchObject({ available: 0, active_count: 2, state: 'busy' })
  await sql`update jobs set status = 'done' where locked_by = 'c'`
  expect(await available()).toMatchObject({ available: 1, active_count: 1 })
  expect(await claim('a')).toHaveLength(1)
})
