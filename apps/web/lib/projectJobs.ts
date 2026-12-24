import type { Sql, TransactionSql } from 'postgres'
import { ERROR_CODES } from '@klipmatic/shared'
import { writeEvent } from './observability'
import { readWorkerAvailability, type WorkerAvailabilitySnapshot, type WorkerRetryReason } from './workerJobs'

export const PIPELINE_TYPES = ['ingest','transcribe','analyze','prepare_thumbnails','render_previews'] as const
type JobType = (typeof PIPELINE_TYPES)[number]
type Status = 'queued'|'running'|'done'|'failed'|'dead'
export type PublicJob = {
  id:string; type:JobType; status:Status; progress:number; error_code:string|null;
  attempts:number; max_attempts:number; run_after:string|null; phase:string|null;
  reason:string|null; can_retry:boolean;
  timeout: WorkerRetryReason | null
  queue_deadline_at: string | null
  availability: WorkerAvailabilitySnapshot | null
}
export class ProjectJobError extends Error {
  constructor(public readonly status:number) { super('Project job request unavailable') }
}
type DB = Sql|TransactionSql
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PHASES = new Set(['preparing','resolving','captions','downloading','transcribing','analyzing',
  'previews','retry_wait','failed','completed'])
const TRANSIENT_REASONS = new Set(['SOURCE_HTTP','RATE_LIMIT','SOURCE_NETWORK','SOURCE_TIMEOUT','EXTRACTOR','PROXY_UNAVAILABLE',
  'BROWSER_UNAVAILABLE','BROWSER_TIMEOUT','BROWSER_CLEANUP','SESSION_EXPIRED','SESSION_CANCELLED',
  'STATE_UNAVAILABLE','MEDIA_INVALID','MEDIA_PROCESSING'])
const CONFIG_REASONS = new Set(['PROXY_AUTH','PROXY_CONFIG','BROWSER_CONFIG','UNSUPPORTED_PLATFORM','PROTOCOL'])
const DEFERRED_REASONS = ['CAPTION_RATE_LIMIT','PROVIDER_WAIT','LOCAL_CAPACITY']
const PERMANENT_REASONS = new Set(['SOURCE_UNSUPPORTED','SOURCE_UNAVAILABLE','SOURCE_RESTRICTED',
  'INVALID_RANGE','PROJECT_MISMATCH','CLIP_MISMATCH','STATE_CHANGED'])
const REASONS = new Set([...TRANSIENT_REASONS,...CONFIG_REASONS,'SOURCE_UNSUPPORTED','SOURCE_UNAVAILABLE',
  'SOURCE_RESTRICTED','INVALID_RANGE','PROJECT_MISMATCH','CLIP_MISMATCH','STATE_CHANGED',
  'CAPACITY','STAGING_LIMIT','MEMORY_LIMIT','DISK_LIMIT','PROFILE_LIMIT','CAPTION_AUDIO_RECOVERY',...DEFERRED_REASONS])
const CODES = new Set<string>([...ERROR_CODES,'RESOURCE_LIMIT'])
export const MAX_QUEUE_WAIT_MS = 5 * 60_000

function retryable(job: {status:string;error_code:string|null;reason:string|null}) {
  if (!['dead','failed'].includes(job.status) || CONFIG_REASONS.has(job.reason ?? '')
      || PERMANENT_REASONS.has(job.reason ?? '')) return false
  if (['SOURCE_BLOCKED','TRANSCRIBE_FAILED','WORKER_LOST','RESOURCE_LIMIT','QUEUE_WAIT_TIMEOUT','JOB_EXECUTION_TIMEOUT'].includes(job.error_code ?? '')) return true
  return job.error_code === 'INTERNAL' && TRANSIENT_REASONS.has(job.reason ?? '')
}

async function ownedProject(sql:DB,userId:string,projectId:string,lock=false) {
  if (!UUID.test(projectId)) throw new ProjectJobError(404)
  const [project] = await sql`select p.source_id from projects p join sources s on s.id=p.source_id
    where p.id=${projectId} and p.user_id=${userId} and p.kind='clipper'
      and (s.is_public or s.owner_user_id=${userId}) ${lock ? sql`for update of p` : sql``}`
  if (!project) throw new ProjectJobError(404)
  return String(project.source_id)
}

type StageJob = {id:string;type:string;created_at:Date|string}
async function advanced(sql:DB,userId:string,projectId:string,job:StageJob,ignoreId:string|null=null) {
  const rows = await sql`select id from jobs where project_id=${projectId} and user_id=${userId}
    and type=any(${sql.array([...PIPELINE_TYPES])}::text[]) and id<>${job.id}
    and (${ignoreId}::uuid is null or id<>${ignoreId}::uuid)
    and ((created_at,id)>(${job.created_at},${job.id}::uuid) or
      (status in ('queued','running','done') and
       array_position(${sql.array([...PIPELINE_TYPES])}::text[],type)>
       array_position(${sql.array([...PIPELINE_TYPES])}::text[],${job.type}))) limit 1`
  return rows.length > 0
}

export async function getProjectJob(sql:Sql,userId:string,projectId:string):Promise<PublicJob|null> {
  const sourceId = await ownedProject(sql,userId,projectId)
  const [row] = await sql`select id,type,status,progress,error_code,attempts,max_attempts,run_after,created_at,
      worker_ready_at(j) as ready_at,worker_deadline_at,clock_timestamp() as database_now,
      queue_timeout_logged_for is not distinct from worker_ready_at(j) as wait_logged,
      execution_meta->>'phase' as phase,execution_meta->>'reason' as reason,
      coalesce(j.status='queued' and j.execution_meta->>'reason'=any(${sql.array(DEFERRED_REASONS)}::text[])
        and j.run_after > statement_timestamp(), false) as deferred,
      payload->>'source_id' as source_id,payload->>'project_id' as payload_project
    from jobs j where project_id=${projectId} and user_id=${userId}
      and type=any(${sql.array([...PIPELINE_TYPES])}::text[]) order by created_at desc,id desc limit 1`
  if (!row) return null
  const queueDeadline = row.status === 'queued' && !row.deferred
    ? new Date(new Date(row.ready_at).getTime() + MAX_QUEUE_WAIT_MS) : null
  const now = new Date(row.database_now).getTime()
  const staleWaitReason = row.status === 'queued' && !row.deferred && DEFERRED_REASONS.includes(row.reason)
  const timeout: WorkerRetryReason | null = queueDeadline && queueDeadline.getTime() <= now ? 'queue_wait'
    : row.status === 'running' && row.worker_deadline_at && new Date(row.worker_deadline_at).getTime() <= now ? 'execution' : null
  const eligible = row.source_id === sourceId && row.payload_project === projectId.toLowerCase()
    && (timeout !== null || retryable({status:row.status,error_code:row.error_code,reason:row.reason}))
    && !await advanced(sql,userId,projectId,row as StageJob)
  const queueDeadlineAt = queueDeadline?.toISOString() ?? null
  if (timeout === 'queue_wait' && !row.wait_logged) {
    const [notice] = await sql`with waiting as (
      select j.id,worker_ready_at(j) as ready_at from jobs j
      where j.id=${row.id} and j.project_id=${projectId} and j.user_id=${userId} and j.status='queued'
        and worker_ready_at(j) <= clock_timestamp() - interval '5 minutes'
        and j.queue_timeout_logged_for is distinct from worker_ready_at(j) for update skip locked
    ) update jobs j set queue_timeout_logged_for=waiting.ready_at from waiting
      where j.id=waiting.id returning waiting.ready_at`
    if (notice) writeEvent('WARNING', 'job.queue_timed_out', { project_id: projectId, job_id: row.id,
      job_type: row.type, error_code: 'QUEUE_WAIT_TIMEOUT', queue_wait_ms: now - new Date(notice.ready_at).getTime() })
  }
  return {
    id:row.id,type:row.type,status:row.status,progress:Number(row.progress),
    error_code:row.error_code == null ? null : CODES.has(row.error_code) ? row.error_code : 'INTERNAL',
    attempts:Number(row.attempts),max_attempts:Math.min(3,Number(row.max_attempts)),
    run_after:row.status === 'queued' && row.run_after ? new Date(row.run_after).toISOString() : null,
    phase:PHASES.has(row.phase) ? row.phase : null,
    reason:!staleWaitReason && REASONS.has(row.reason) ? row.reason : null,
    can_retry:eligible, timeout, queue_deadline_at:queueDeadlineAt,
    availability: !row.deferred && (row.status === 'queued' || row.status === 'running')
      ? await readWorkerAvailability(sql, row.type) : null,
  }
}

export async function retryProjectJob(sql:Sql,userId:string,projectId:string,failedJobId:string,
                                      intent?: WorkerRetryReason):Promise<{jobId:string;created:boolean}> {
  if (!UUID.test(failedJobId)) throw new ProjectJobError(409)
  return await sql.begin(async tx => {
    await ownedProject(tx,userId,projectId)
    const [job] = await tx`select id,type,status,created_at,payload,error_code,priority,
      worker_ready_at(j) as ready_at,worker_deadline_at,attempts,
      execution_meta->>'reason' as reason from jobs j
      where id=${failedJobId} and project_id=${projectId} and user_id=${userId} for update`
    if (!job) throw new ProjectJobError(404)
    // Match the worker's job -> project lock order. An invalid old request
    // must not hold the project while a worker finalizes its own job.
    const sourceId = await ownedProject(tx,userId,projectId,true)
    if (!PIPELINE_TYPES.includes(job.type)
        || job.payload?.source_id !== sourceId || job.payload?.project_id !== projectId.toLowerCase()) {
      throw new ProjectJobError(409)
    }
    const [replacement] = await tx`select id,status from jobs where retry_of=${failedJobId}
      and user_id=${userId} and project_id=${projectId}`
    if (await advanced(tx,userId,projectId,job as StageJob,replacement?.id ?? null)) throw new ProjectJobError(409)

    if (job.status === 'running' && intent === 'execution') {
      const [settled] = await tx`select status,error_code from settle_worker_job(${job.id},'JOB_EXECUTION_TIMEOUT',null,${job.attempts})`
      if (!settled) throw new ProjectJobError(409)
      if (settled.status === 'queued') return {jobId:String(job.id),created:false}
      job.status = settled.status
      job.error_code = settled.error_code
    }
    if (job.status === 'queued' && intent === 'execution' && job.error_code === 'JOB_EXECUTION_TIMEOUT') {
      return {jobId:String(job.id),created:false}
    }
    const queuedRetry = job.status === 'queued' && intent === 'queue_wait'
    if (queuedRetry) {
      const [retired] = await tx`update jobs set status='failed',error_code='QUEUE_WAIT_TIMEOUT',
        error_msg='Waktu tunggu antrean habis.',updated_at=clock_timestamp()
        where id=${job.id} and status='queued'
          and ${job.ready_at}::timestamptz <= clock_timestamp() - interval '5 minutes' returning id`
      if (!retired) throw new ProjectJobError(409)
    } else if (!retryable({status:job.status,error_code:job.error_code,reason:job.reason})) {
      throw new ProjectJobError(409)
    }
    if (replacement) {
      if (!['queued','running'].includes(replacement.status)) throw new ProjectJobError(409)
      return {jobId:String(replacement.id),created:false}
    }
    const [created] = await tx`insert into jobs(type,status,priority,user_id,project_id,payload,attempts,max_attempts,retry_of)
      values (${job.type},'queued',${job.priority},${userId},${projectId},${tx.json(job.payload)},0,3,${failedJobId}) returning id`
    return {jobId:String(created!.id),created:true}
  }) as {jobId:string;created:boolean}
}
