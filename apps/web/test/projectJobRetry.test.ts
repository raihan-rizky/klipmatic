import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import type postgres from 'postgres'
import { freshDb, makeUser } from '../../../packages/db/test/helpers'
import { getProjectJob, retryProjectJob } from '../lib/projectJobs'

let sql: postgres.Sql
let alice: string
let bob: string
beforeAll(async () => {
  sql = await freshDb()
  alice = await makeUser(sql, 'retry-alice@test.id')
  bob = await makeUser(sql, 'retry-bob@test.id')
})
afterAll(async () => { await sql?.end() })

async function fixture(type = 'ingest', status = 'dead', code = 'SOURCE_BLOCKED', reason?: string) {
  const [source] = await sql`insert into sources(kind,external_id,is_public,url_original,status,duration_sec)
    values ('youtube',gen_random_uuid()::text,true,'https://youtu.be/srREmJr8BwI','pending',120) returning id`
  const [project] = await sql`insert into projects(user_id,source_id,title)
    values (${alice},${source!.id},'retry') returning id`
  const payload = { project_id: project!.id, source_id: source!.id }
  const [job] = await sql`insert into jobs(type,status,user_id,project_id,payload,attempts,max_attempts,error_code,error_msg,execution_meta)
    values (${type},${status},${alice},${project!.id},${sql.json(payload)},3,3,${code},
      'synthetic-cookie; https://media.test/?signature=private',${sql.json(reason ? {phase:'failed',reason} : {})}) returning id`
  return { pid: String(project!.id), jid: String(job!.id), sid: String(source!.id), payload }
}

test('legacy exhausted SOURCE_BLOCKED exposes safe recovery without leaking diagnostics', async () => {
  const f = await fixture()
  const job = await getProjectJob(sql, alice, f.pid)
  expect(job).toMatchObject({ id:f.jid, status:'dead', attempts:3, max_attempts:3, can_retry:true })
  expect(Object.keys(job!).sort()).toEqual(['id','type','status','progress','error_code','attempts',
    'max_attempts','run_after','phase','reason','can_retry','timeout','queue_deadline_at','availability'].sort())
  expect(JSON.stringify(job)).not.toMatch(/cookie|signature|private|payload|error_msg|worker/)
})

test('exhausted direct media timeout offers the same safe manual recovery', async () => {
  const f = await fixture('ingest','dead','INTERNAL','SOURCE_TIMEOUT')
  expect(await getProjectJob(sql,alice,f.pid)).toMatchObject({reason:'SOURCE_TIMEOUT',can_retry:true})
  expect(await retryProjectJob(sql,alice,f.pid,f.jid)).toMatchObject({created:true})
})

test('parallel retry clicks create one replacement and keep original history', async () => {
  const f = await fixture()
  const responses = await Promise.all(Array.from({length:6}, () => retryProjectJob(sql, alice, f.pid, f.jid)))
  expect(new Set(responses.map(r => r.jobId)).size).toBe(1)
  expect(responses.filter(r => r.created)).toHaveLength(1)
  const rows = await sql`select type,status,attempts,max_attempts,user_id,project_id,payload from jobs where retry_of=${f.jid}`
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({type:'ingest',status:'queued',attempts:0,max_attempts:3,
    user_id:alice,project_id:f.pid,payload:f.payload})
  const [old] = await sql`select status,attempts from jobs where id=${f.jid}`
  expect(old).toEqual({status:'dead',attempts:3})
})

test('another owner and Hyperframes projects cannot be read or retried here', async () => {
  const f = await fixture()
  await expect(getProjectJob(sql,bob,f.pid)).rejects.toMatchObject({status:404})
  await expect(retryProjectJob(sql,bob,f.pid,f.jid)).rejects.toMatchObject({status:404})
  await sql`update projects set kind='hyperframes',source_id=null where id=${f.pid}`
  await expect(getProjectJob(sql,alice,f.pid)).rejects.toMatchObject({status:404})
  await expect(retryProjectJob(sql,alice,f.pid,f.jid)).rejects.toMatchObject({status:404})
})

test('an old tab cannot restart ingest after analysis has completed', async () => {
  const f = await fixture()
  await sql`insert into jobs(type,status,user_id,project_id,payload) values
    ('analyze','done',${alice},${f.pid},${sql.json(f.payload)})`
  await expect(retryProjectJob(sql,alice,f.pid,f.jid)).rejects.toMatchObject({status:409})
  expect(await sql`select id from jobs where retry_of=${f.jid}`).toHaveLength(0)
})

test('replacement lookup does not bypass a newer completed stage', async () => {
  const f = await fixture()
  await retryProjectJob(sql,alice,f.pid,f.jid)
  await sql`insert into jobs(type,status,user_id,project_id,payload) values
    ('analyze','done',${alice},${f.pid},${sql.json(f.payload)})`
  await expect(retryProjectJob(sql,alice,f.pid,f.jid)).rejects.toMatchObject({status:409})
})

test.each([
  ['SOURCE_UNAVAILABLE',null], ['SOURCE_GEOBLOCKED',null], ['SOURCE_AGE_RESTRICTED',null],
  ['BYOK_INVALID',null], ['INTERNAL',null], ['INTERNAL','PROXY_AUTH'], ['INTERNAL','BROWSER_CONFIG'],
  ['SOURCE_BLOCKED','SOURCE_RESTRICTED'], ['SOURCE_BLOCKED','SOURCE_UNAVAILABLE'],
])('terminal/config failure %s %s has no manual retry', async (code,reason) => {
  const f = await fixture('ingest','failed',code!,reason ?? undefined)
  expect((await getProjectJob(sql,alice,f.pid))!.can_retry).toBe(false)
  await expect(retryProjectJob(sql,alice,f.pid,f.jid)).rejects.toMatchObject({status:409})
})

test.each(['queued','running','done'])('nonfailed %s job cannot be retried', async status => {
  const f = await fixture('ingest',status)
  await expect(retryProjectJob(sql,alice,f.pid,f.jid)).rejects.toMatchObject({status:409})
})

test('five minutes of eligible waiting allows a single replacement', async () => {
  const f = await fixture('ingest', 'queued')
  await sql`update jobs set created_at=now()-interval '5 minutes', updated_at=now()-interval '4 minutes 59 seconds',
    run_after=now()-interval '4 minutes 59 seconds' where id=${f.jid}`
  expect(await getProjectJob(sql, alice, f.pid)).toMatchObject({ status: 'queued', timeout: null, can_retry: false })
  await expect(retryProjectJob(sql, alice, f.pid, f.jid, 'queue_wait')).rejects.toMatchObject({ status: 409 })
  await sql`update jobs set updated_at=now()-interval '5 minutes 1 second',
    run_after=now()-interval '5 minutes 1 second' where id=${f.jid}`
  const log = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const snapshots = await Promise.all(Array.from({ length: 5 }, () => getProjectJob(sql, alice, f.pid)))
    expect(snapshots).toEqual(Array.from({ length: 5 }, () => expect.objectContaining({
      status: 'queued', timeout: 'queue_wait', can_retry: true,
    })))
    expect(log.mock.calls.filter(([message]) => String(message).includes('job.queue_timed_out'))).toHaveLength(1)
  } finally { log.mockRestore() }
  const replies = await Promise.all(Array.from({ length: 5 }, () => retryProjectJob(sql, alice, f.pid, f.jid, 'queue_wait')))
  expect(new Set(replies.map(reply => reply.jobId)).size).toBe(1)
  expect(replies.filter(reply => reply.created)).toHaveLength(1)
  expect((await sql`select error_code from jobs where id=${f.jid}`)[0]?.error_code).toBe('QUEUE_WAIT_TIMEOUT')
})

test('an expired executing job can be recovered by its owner while the worker is away', async () => {
  const f = await fixture('analyze', 'running')
  await sql`update jobs set attempts=1,worker_deadline_at=now()-interval '2 seconds' where id=${f.jid}`
  expect(await getProjectJob(sql, alice, f.pid)).toMatchObject({ status: 'running', timeout: 'execution', can_retry: true })
  await expect(retryProjectJob(sql, alice, f.pid, f.jid, 'queue_wait')).rejects.toMatchObject({ status: 409 })
  expect(await retryProjectJob(sql, alice, f.pid, f.jid, 'execution')).toEqual({ jobId: f.jid, created: false })
  expect(await getProjectJob(sql, alice, f.pid)).toMatchObject({
    status: 'queued', error_code: 'JOB_EXECUTION_TIMEOUT', timeout: null, can_retry: false, attempts: 1,
  })
})

test.each([
  ['ingest', 'CAPTION_RATE_LIMIT'],
  ['transcribe', 'LOCAL_CAPACITY'],
  ['analyze', 'PROVIDER_WAIT'],
])('%s reports a scheduled %s wait before the queue clock starts', async (type, reason) => {
  const f = await fixture(type, 'queued', 'INTERNAL')
  await sql`update jobs set created_at=now()-interval '10 minutes', updated_at=now()-interval '6 minutes',
    run_after=now()+interval '1 minute', execution_meta=${sql.json({ phase: 'retry_wait', reason })}
    where id=${f.jid}`
  expect(await getProjectJob(sql, alice, f.pid)).toMatchObject({
    status: 'queued', reason, can_retry: false, timeout: null, queue_deadline_at: null, availability: null,
  })
  await expect(retryProjectJob(sql, alice, f.pid, f.jid, 'queue_wait')).rejects.toMatchObject({ status: 409 })

  await sql`update jobs set run_after=now()-interval '1 second' where id=${f.jid}`
  expect(await getProjectJob(sql, alice, f.pid)).toMatchObject({
    status: 'queued', reason: null, can_retry: false, timeout: null, queue_deadline_at: expect.any(String),
  })
})

test('analysis without a valid transcript window exposes a terminal no-results code', async () => {
  const f = await fixture('analyze', 'failed', 'NO_HIGHLIGHTS')
  expect(await getProjectJob(sql, alice, f.pid)).toMatchObject({
    status: 'failed', error_code: 'NO_HIGHLIGHTS', can_retry: false,
  })
})

test('session expiry is retryable but unrelated job types and mismatched sources are rejected', async () => {
  const f = await fixture('render_previews','dead','INTERNAL','SESSION_EXPIRED')
  expect((await getProjectJob(sql,alice,f.pid))!.can_retry).toBe(true)
  await sql`update jobs set payload=${sql.json({...f.payload,source_id:'00000000-0000-0000-0000-000000000000'})} where id=${f.jid}`
  await expect(retryProjectJob(sql,alice,f.pid,f.jid)).rejects.toMatchObject({status:409})
  const other = await fixture('probe_asset')
  await expect(retryProjectJob(sql,alice,other.pid,other.jid)).rejects.toMatchObject({status:409})
})

test('foreign job ownership is rejected even inside an owned project', async () => {
  const f = await fixture()
  await sql`update jobs set user_id=${bob} where id=${f.jid}`
  await expect(retryProjectJob(sql,alice,f.pid,f.jid)).rejects.toMatchObject({status:404})
})

test.each(['original','replacement'])('retry does not deadlock a worker finalizing the %s job', async kind => {
  const f=await fixture('ingest',kind==='original'?'running':'dead')
  const workerJob=kind==='original'?f.jid:(await retryProjectJob(sql,alice,f.pid,f.jid)).jobId
  let pending:Promise<{value?:{jobId:string};error?:{status?:number}}> | undefined
  try {
    await sql.begin(async worker => {
      await worker`select id from jobs where id=${workerJob} for update`
      let finished=false
      pending=retryProjectJob(sql,alice,f.pid,f.jid).then(value=>({value}),error=>({error}))
        .finally(()=>{finished=true})
      // Wait until the competing request either returns or blocks on our job.
      for(let n=0;n<40 && !finished;n++) {
        const [row]=await sql`select exists(select 1 from pg_stat_activity where datname=current_database()
          and pid<>pg_backend_pid() and wait_event_type='Lock') as waiting`
        if(row!.waiting) break
        await new Promise(resolve=>setTimeout(resolve,50))
      }
      await worker.unsafe("set local lock_timeout='1s'")
      await worker`select id from projects where id=${f.pid} for update`
    })
  } finally {
    const result=await pending
    if(kind==='original') expect(result?.error).toMatchObject({status:409})
    else expect(result?.value?.jobId).toBe(workerJob)
  }
})
