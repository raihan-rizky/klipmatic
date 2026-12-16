import { randomUUID } from 'node:crypto'
import type postgres from 'postgres'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { asUser, freshDb, makeUser } from './helpers'

let sql: postgres.Sql
beforeAll(async () => { sql = await freshDb() }, 30_000)
afterAll(async () => { await sql?.end() })

async function enqueue() {
  const userId = await makeUser(sql, randomUUID() + '@generation.test')
  const projectId = randomUUID()
  const revisionId = randomUUID()
  const runId = randomUUID()
  const jobId = randomUUID()
  await sql`insert into projects (id, user_id, kind, title) values (${projectId}, ${userId}, 'hyperframes', 'Progress')`
  await sql`insert into hyperframe_projects (project_id) values (${projectId})`
  await sql`insert into hyperframe_revisions (id, project_id, number, input) values (${revisionId}, ${projectId}, 1, '{}')`
  await sql`insert into hyperframe_layer_scenes (revision_id, project_id, document, state)
    values (${revisionId}, ${projectId}, '{"layers":[],"groups":[]}', 'pending')`
  await sql`insert into hyperframe_layer_runs (id, project_id, revision_id, ordinal, request)
    values (${runId}, ${projectId}, ${revisionId}, 1, '{"mode":"scene","slots":[]}')`
  await sql`insert into jobs (id, project_id, user_id, type, payload, max_attempts)
    values (${jobId}, ${projectId}, ${userId}, 'hyperframes_layers', ${sql.json({ run_id: runId, revision_id: revisionId })}, 1)`
  return { userId, projectId, revisionId, runId, jobId }
}

const attempt = async (runId: string) => (await sql`select * from hyperframe_layer_run_attempts where run_id=${runId} order by attempt desc limit 1`)[0]!

test('queue and claim milestones are durable and heartbeats leave claim time intact', async () => {
  const { jobId, runId, userId } = await enqueue()
  expect(await attempt(runId)).toMatchObject({ attempt: 1, claimed_at: null, slots: null, ready_count: 0 })
  const [claim] = await sql`select id, locked_at from claim_worker_job('generation-progress', array['hyperframes_layers'])`
  expect(claim?.id).toBe(jobId)
  await sql`update jobs set locked_at=locked_at + interval '1 second' where id=${jobId}`
  await sql`select record_layer_generation_stage(${runId},1,'media_started')`
  await sql`select record_layer_generation_stage(${runId},1,'media_prepared')`
  await sql`select record_layer_generation_stage(${runId},1,'dispatched',220)`
  await sql`select record_layer_generation_stage(${runId},1,'first_content')`
  const progress = await attempt(runId)
  expect(progress.claimed_at).toEqual(claim?.locked_at)
  expect(progress.prompt_bytes).toBe(220)
  const timestamps = [progress.queued_at, progress.claimed_at, progress.media_started_at,
    progress.media_prepared_at, progress.dispatched_at, progress.first_content_at] as Date[]
  expect(timestamps.every((value, index) => index === 0 || value >= timestamps[index - 1]!)).toBe(true)
  await expect(asUser(sql, userId, tx => tx`select * from hyperframe_layer_run_attempts`)).resolves.toEqual([])
  await sql`update jobs set status='done' where id=${jobId}`
})

test('timeout settles unfinished slots and late checkpoint writes cannot change outcomes', async () => {
  const { jobId, runId, revisionId } = await enqueue()
  await sql`select id from claim_worker_job('generation-progress', array['hyperframes_layers'])`
  await sql`update hyperframe_layer_runs set status='running' where id=${runId}`
  const plan = [{ id: 'title' }, { id: 'effect' }, { id: 'caption' }]
  const ready = [{ id: 'title', state: 'ready' }, { id: 'effect', state: 'ready' }]
  await sql.begin(async tx => {
    await tx`select record_layer_generation_slots(${runId},1,${tx.json(plan)},'[]')`
    await tx`update hyperframe_layer_scenes
      set document=jsonb_set(document,'{layers}','[{"id":"title"},{"id":"effect"}]'), pending=${tx.json([
        { id: 'caption', kind: 'text', status: 'pending', runId },
      ])} where revision_id=${revisionId}`
    await tx`select record_layer_generation_slots(${runId},1,null,${tx.json(ready)})`
  })
  const published = await attempt(runId)
  expect(published.ready_count).toBe(2)
  expect(published.first_ready_at).toBeInstanceOf(Date)
  await sql`select record_layer_generation_slots(${runId},1,null,${sql.json(ready)})`
  expect((await attempt(runId)).first_ready_at).toEqual(published.first_ready_at)
  await sql`update jobs set worker_deadline_at=now() - interval '1 second' where id=${jobId}`
  await sql`select status from settle_worker_job(${jobId},'JOB_EXECUTION_TIMEOUT')`
  const terminal = await attempt(runId)
  expect(terminal).toMatchObject({ outcome: 'failed', ready_count: 2, slots: [
    { id: 'title', state: 'ready' }, { id: 'effect', state: 'ready' }, { id: 'caption', state: 'failed' },
  ] })
  await sql`select record_layer_generation_slots(${runId},1,null,'[{"id":"caption","state":"ready"}]')`
  expect(await attempt(runId)).toEqual(terminal)
})

test('timeout publishes prepared effects only when their targets exist', async () => {
  const { jobId, runId, revisionId } = await enqueue()
  await sql`select id from claim_worker_job('generation-progress', array['hyperframes_layers'])`
  const pending = [
    { id: 'caption', kind: 'text', status: 'pending', runId },
    ...[{ id: 'bounce', targetId: 'caption' }, { id: 'wipe', targetId: 'title' }].map(effect => ({
      id: effect.id, kind: 'effect', runId, status: 'pending', prepared: { ...effect, kind: 'effect' },
    })),
  ]
  await sql`select record_layer_generation_slots(${runId},1,${sql.json(pending.map(({ id }) => ({ id })))},'[]')`
  await sql`update hyperframe_layer_scenes set document=jsonb_set(document,'{layers}','[{"id":"title"}]'),
    pending=${sql.json(pending)} where revision_id=${revisionId}`
  await sql`update jobs set worker_deadline_at=now() - interval '1 second' where id=${jobId}`
  await sql`select status from settle_worker_job(${jobId},'JOB_EXECUTION_TIMEOUT')`

  const [scene] = await sql`select document,pending from hyperframe_layer_scenes where revision_id=${revisionId}`
  expect(scene?.document.layers.map((layer: { id: string }) => layer.id)).toEqual(['title', 'wipe'])
  expect(scene?.pending).toMatchObject([{ id: 'caption', status: 'failed' }, { id: 'bounce', status: 'failed' }])
  expect(await attempt(runId)).toMatchObject({ outcome: 'failed', ready_count: 1, slots: [
    { id: 'caption', state: 'failed' }, { id: 'bounce', state: 'failed' }, { id: 'wipe', state: 'ready' },
  ] })
})

test('an ETA requires 20 comparable successes and is anchored to the observed milestone', async () => {
  const { runId, projectId, revisionId } = await enqueue()
  const seed = async (start: number, end: number, mode: 'scene' | 'new' = 'scene') => {
    await sql`with fixtures as (
      insert into hyperframe_layer_runs (id,project_id,revision_id,ordinal,request,status)
      select gen_random_uuid(),${projectId},${revisionId},n,jsonb_build_object('mode',${mode}::text),'done'
      from generate_series(${start}::integer,${end}::integer) n returning id,ordinal
    ) insert into hyperframe_layer_run_attempts
      (run_id,attempt,mode,preset,has_media,queued_at,dispatched_at,finished_at,outcome)
    select id,1,${mode},false,false,now() - interval '1 minute',now() - interval '50 seconds',
      now() - interval '50 seconds' + make_interval(secs => case when ordinal <= 11 then 20 else 40 end),'completed'
    from fixtures`
  }
  await seed(2, 20)
  await seed(50, 55, 'new')
  await sql`select record_layer_generation_stage(${runId},1,'dispatched',100)`
  const early = await attempt(runId)
  expect(early.eta_lower_at).toBeNull()
  expect(early.eta_upper_at).toBeNull()

  await seed(21, 21)
  await sql`select refresh_layer_generation_estimate(${runId},1)`
  const estimated = await attempt(runId)
  expect(estimated.eta_lower_at.getTime() - estimated.dispatched_at.getTime()).toBe(20_000)
  expect(estimated.eta_upper_at.getTime() - estimated.dispatched_at.getTime()).toBe(40_000)
})
