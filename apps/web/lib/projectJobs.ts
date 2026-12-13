import type { Sql, TransactionSql } from 'postgres'
import { ERROR_CODES } from '@klipmatic/shared'

export const PIPELINE_TYPES = ['ingest','transcribe','analyze','prepare_thumbnails','render_previews'] as const
type JobType = (typeof PIPELINE_TYPES)[number]
type Status = 'queued'|'running'|'done'|'failed'|'dead'
export type PublicJob = {
  id:string; type:JobType; status:Status; progress:number; error_code:string|null;
  attempts:number; max_attempts:number; run_after:string|null; phase:string|null;
  reason:string|null; can_retry:boolean;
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
const PERMANENT_REASONS = new Set(['SOURCE_UNSUPPORTED','SOURCE_UNAVAILABLE','SOURCE_RESTRICTED',
  'INVALID_RANGE','PROJECT_MISMATCH','CLIP_MISMATCH','STATE_CHANGED'])
const REASONS = new Set([...TRANSIENT_REASONS,...CONFIG_REASONS,'SOURCE_UNSUPPORTED','SOURCE_UNAVAILABLE',
  'SOURCE_RESTRICTED','INVALID_RANGE','PROJECT_MISMATCH','CLIP_MISMATCH','STATE_CHANGED',
  'CAPACITY','STAGING_LIMIT','MEMORY_LIMIT','DISK_LIMIT','PROFILE_LIMIT'])
const CODES = new Set<string>([...ERROR_CODES,'RESOURCE_LIMIT'])

function retryable(job: {status:string;error_code:string|null;reason:string|null}) {
  if (!['dead','failed'].includes(job.status) || CONFIG_REASONS.has(job.reason ?? '')
      || PERMANENT_REASONS.has(job.reason ?? '')) return false
  if (['SOURCE_BLOCKED','TRANSCRIBE_FAILED','WORKER_LOST','RESOURCE_LIMIT'].includes(job.error_code ?? '')) return true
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
      execution_meta->>'phase' as phase,execution_meta->>'reason' as reason,
      payload->>'source_id' as source_id,payload->>'project_id' as payload_project
    from jobs where project_id=${projectId} and user_id=${userId}
      and type=any(${sql.array([...PIPELINE_TYPES])}::text[]) order by created_at desc,id desc limit 1`
  if (!row) return null
  const eligible = row.source_id === sourceId && row.payload_project === projectId.toLowerCase()
    && retryable({status:row.status,error_code:row.error_code,reason:row.reason})
    && !await advanced(sql,userId,projectId,row as StageJob)
  return {
    id:row.id,type:row.type,status:row.status,progress:Number(row.progress),
    error_code:row.error_code == null ? null : CODES.has(row.error_code) ? row.error_code : 'INTERNAL',
    attempts:Number(row.attempts),max_attempts:Math.min(3,Number(row.max_attempts)),
    run_after:row.status === 'queued' && row.run_after ? new Date(row.run_after).toISOString() : null,
    phase:PHASES.has(row.phase) ? row.phase : null,reason:REASONS.has(row.reason) ? row.reason : null,
    can_retry:eligible,
  }
}

export async function retryProjectJob(sql:Sql,userId:string,projectId:string,failedJobId:string):Promise<{jobId:string;created:boolean}> {
  if (!UUID.test(failedJobId)) throw new ProjectJobError(409)
  return await sql.begin(async tx => {
    await ownedProject(tx,userId,projectId)
    const [job] = await tx`select id,type,status,created_at,payload,error_code,priority,
      execution_meta->>'reason' as reason from jobs
      where id=${failedJobId} and project_id=${projectId} and user_id=${userId} for update`
    if (!job) throw new ProjectJobError(404)
    // Match the worker's job -> project lock order. An invalid old request
    // must not hold the project while a worker finalizes its own job.
    const sourceId = await ownedProject(tx,userId,projectId,true)
    if (!PIPELINE_TYPES.includes(job.type) || !retryable({status:job.status,error_code:job.error_code,reason:job.reason})
        || job.payload?.source_id !== sourceId || job.payload?.project_id !== projectId.toLowerCase()) {
      throw new ProjectJobError(409)
    }
    const [replacement] = await tx`select id,status from jobs where retry_of=${failedJobId}
      and user_id=${userId} and project_id=${projectId}`
    if (await advanced(tx,userId,projectId,job as StageJob,replacement?.id ?? null)) throw new ProjectJobError(409)
    if (replacement) {
      if (!['queued','running'].includes(replacement.status)) throw new ProjectJobError(409)
      return {jobId:String(replacement.id),created:false}
    }
    const [created] = await tx`insert into jobs(type,status,priority,user_id,project_id,payload,attempts,max_attempts,retry_of)
      values (${job.type},'queued',${job.priority},${userId},${projectId},${tx.json(job.payload)},0,3,${failedJobId}) returning id`
    return {jobId:String(created!.id),created:true}
  }) as {jobId:string;created:boolean}
}
