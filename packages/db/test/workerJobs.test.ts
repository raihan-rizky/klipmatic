import { afterAll, beforeAll, expect, test } from 'vitest'
import { asUser, freshDb, makeUser } from './helpers'

let sql: Awaited<ReturnType<typeof freshDb>>

beforeAll(async () => { sql = await freshDb('0011') })
afterAll(async () => { await sql?.end() })

async function enqueue(type: string, count: number) {
  return sql`insert into jobs (type, payload) select ${type},
    jsonb_build_object('revision_id',gen_random_uuid(),'stage_key','fixture','render_only',true,
      'attempt',1,'export_id',gen_random_uuid()) from generate_series(1,${count}) returning id`
}

async function claim(owner: string, type: string, resource: string | null = null) {
  return (await sql`select * from claim_worker_job(${owner}, array[${type}]::text[], ${resource})`)[0]
}

test('two features each claim at most three jobs across competing connections', async () => {
  await enqueue('ingest', 8)
  await enqueue('transcribe', 8)
  for (let round = 0; round < 3; round++) {
    await Promise.all(['ingest', 'transcribe'].flatMap(type =>
      Array.from({ length: 5 }, (_, slot) => claim(type + slot, type)),
    ))
  }
  for (const type of ['ingest', 'transcribe']) {
    expect(await sql`select id from jobs where type=${type} and status='running'`).toHaveLength(3)
    expect(await sql`select id from jobs where type=${type} and status='queued' and attempts=0`).toHaveLength(5)
  }
  await sql`delete from jobs where type in ('ingest','transcribe')`
})

test('one renderer can be reserved only once across render features', async () => {
  await enqueue('hyperframes_render', 1)
  await enqueue('hyperframes_validate', 1)
  const first = await claim('render-a', 'hyperframes_render', 'renderer-a')
  expect(first?.worker_resource_key).toBe('renderer-a')
  expect(await claim('render-b', 'hyperframes_validate', 'renderer-a')).toBeUndefined()
  expect(await claim('render-b', 'hyperframes_validate', 'renderer-b')).toBeDefined()
  await sql`delete from jobs where type in ('hyperframes_render','hyperframes_validate')`
})

test('expired claims release exactly once and reserve capacity through cleanup', async () => {
  await enqueue('probe_asset', 4)
  const first = await claim('probe-a', 'probe_asset')
  expect(first?.worker_deadline_at).toBeTruthy()
  await claim('probe-b', 'probe_asset')
  await claim('probe-c', 'probe_asset')
  await sql`update jobs set worker_deadline_at=now()-interval '1 second' where id=${first!.id}`
  const [recovered] = await sql`select * from recover_worker_jobs(array['probe_asset']::text[])`
  expect(recovered).toMatchObject({ job_id: first!.id, code: 'JOB_EXECUTION_TIMEOUT', status: 'queued' })
  expect(await sql`select * from recover_worker_jobs(array['probe_asset']::text[])`).toHaveLength(0)
  expect(await claim('probe-d', 'probe_asset')).toBeUndefined()
  await sql`update jobs set worker_cleanup_until=now()-interval '1 second' where id=${first!.id}`
  const replacement = await claim('probe-d', 'probe_asset')
  expect(replacement?.id).toBeTruthy()
  expect(replacement?.id).not.toBe(first!.id)
  await sql`delete from jobs where type='probe_asset'`
})

test('minute checkpoints keep eligibility and attempts stable even across concurrent observers', async () => {
  const [job] = await enqueue('analyze', 1)
  await sql`update jobs set created_at=now()-interval '61 seconds', updated_at=now()-interval '61 seconds',
    run_after=now()-interval '61 seconds' where id=${job!.id}`
  const passes = await Promise.all([
    sql`select * from worker_queue_checkpoint(array['analyze']::text[])`,
    sql`select * from worker_queue_checkpoint(array['analyze']::text[])`,
  ])
  expect(passes.flat()).toEqual([expect.objectContaining({ job_id: job!.id, wait_minute: 1 })])
  const [control] = await sql`select attempts, progress, status from jobs where id=${job!.id}`
  expect(control).toEqual({ attempts: 0, progress: 0, status: 'queued' })
  for (const minute of [2, 3, 4]) {
    await sql`update jobs set created_at=now()-make_interval(secs => ${60 * minute + 1}),
      updated_at=now()-make_interval(secs => ${60 * minute + 1}),
      run_after=now()-make_interval(secs => ${60 * minute + 1}) where id=${job!.id}`
    expect(await sql`select * from worker_queue_checkpoint(array['analyze']::text[])`).toEqual([
      expect.objectContaining({ job_id: job!.id, wait_minute: minute }),
    ])
  }
  const original = (await sql`select worker_ready_at(j) as age from jobs j where id=${job!.id}`)[0]
  const claimed = await claim('analyze-ready', 'analyze')
  await sql`select defer_worker_job(${job!.id},'analyze-ready',${claimed!.attempts})`
  expect((await sql`select worker_ready_at(j) as age, attempts, queue_checkpoint, status
    from jobs j where id=${job!.id}`)[0]).toEqual({ ...original, attempts: 0, queue_checkpoint: 4, status: 'queued' })
  expect(await sql`select * from worker_queue_checkpoint(array['analyze']::text[])`).toHaveLength(0)
  await sql`update jobs set run_after=now()+interval '5 minutes' where id=${job!.id}`
  expect(await sql`select * from worker_queue_checkpoint(array['analyze']::text[])`).toHaveLength(0)
})

test('availability counts fresh compatible idle lanes and shared resources once', async () => {
  await sql`select report_worker_capacity('render-first', array['hyperframes_export'], 'test-renderer', true)`
  await sql`select report_worker_capacity('render-alias', array['hyperframes_export'], 'test-renderer', true)`
  await sql`select report_worker_capacity('render-stale', array['hyperframes_export'], 'other-renderer', true)`
  await sql`update worker_capacity set reported_at=now()-interval '31 seconds' where worker_id='render-stale'`
  const [free] = await sql`select * from worker_availability('hyperframes_export')`
  expect(free).toMatchObject({ available: 1, state: 'available' })
  await enqueue('hyperframes_export', 1)
  await claim('render-first', 'hyperframes_export', 'test-renderer')
  const [busy] = await sql`select * from worker_availability('hyperframes_export')`
  expect(busy).toMatchObject({ available: 0, state: 'busy' })
  await sql`select report_worker_capacity('media-health',array['ingest','analyze'],null,true,array['ingest'])`
  expect((await sql`select * from worker_availability('ingest')`)[0]).toMatchObject({ available: 0, state: 'unavailable' })
  expect((await sql`select * from worker_availability('analyze')`)[0]).toMatchObject({ available: 1, state: 'available' })
  await sql`update worker_capacity set reported_at=now()-interval '31 seconds' where worker_id='media-health'`
  expect((await sql`select * from worker_availability('analyze')`)[0]).toMatchObject({ available: 0, state: 'unavailable' })
  const user = await makeUser(sql, 'worker-private@example.test')
  await expect(asUser(sql, user, tx => tx`select * from worker_availability('hyperframes_export')`)).rejects.toMatchObject({ code: '42501' })
})
