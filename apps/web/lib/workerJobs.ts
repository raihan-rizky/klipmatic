import type { Sql, TransactionSql } from 'postgres'

export interface WorkerAvailabilitySnapshot {
  available: number | null
  state: 'available' | 'busy' | 'unavailable' | 'unknown'
  observedAt: string
}

export type WorkerRetryReason = 'queue_wait' | 'execution'
export type JobSql = Sql | TransactionSql

export function isWorkerRetryReason(value: unknown): value is WorkerRetryReason {
  return value === 'queue_wait' || value === 'execution'
}

export async function readWorkerAvailability(sql: JobSql, type: string): Promise<WorkerAvailabilitySnapshot> {
  const [row] = await sql`select * from worker_availability(${type})`
  return {
    available: row!.state === 'unknown' ? null : Number(row!.available),
    state: row!.state,
    observedAt: new Date(row!.observed_at).toISOString(),
  }
}

type Subject = 'revision_id' | 'run_id' | 'export_id'

export async function readOwnedWorkerJob(sql: JobSql, userId: string, projectId: string,
  subject: Subject, id: string, jobTypes: string[], options: { activeOnly?: boolean; lock?: boolean } = {},
) {
  const active = options.activeOnly ? sql`and j.status in ('queued','running')` : sql``
  const order = options.activeOnly ? sql`expired desc, (j.status='queued') desc,` : sql``
  const lock = options.lock ? sql`for update of j` : sql``
  const [job] = await sql`select j.id,j.type,j.attempts,j.status,
      coalesce(j.status='running' and j.worker_deadline_at <= clock_timestamp(), false) as expired,
      j.error_code,j.payload->>'run_id' as run_id
    from jobs j join projects p on p.id=j.project_id and p.user_id=${userId}
    where j.user_id=${userId} and j.project_id=${projectId} and p.kind='hyperframes'
      and j.type=any(${sql.array(jobTypes)}::text[]) and j.payload->>(${subject}::text)=${id}
      ${active}
    order by ${order} j.created_at desc,j.id desc limit 1 ${lock}`
  return job
}

export async function recoverOwnedWorkerJob(tx: TransactionSql, userId: string, projectId: string,
  subject: Subject, id: string, jobTypes: string[],
): Promise<{ jobId: string; runId: string | null } | null> {
  const job = await readOwnedWorkerJob(tx, userId, projectId, subject, id, jobTypes, { lock: true })
  if (!job) return null
  if (job.expired) {
    const [result] = await tx`select status from settle_worker_job(${job.id},'JOB_EXECUTION_TIMEOUT',null,${job.attempts})`
    if (result?.status === 'queued') return { jobId: String(job.id), runId: job.run_id }
  } else if (job.status === 'queued' && job.error_code === 'JOB_EXECUTION_TIMEOUT') {
    return { jobId: String(job.id), runId: job.run_id }
  }
  return null
}

export async function ownedWorkerProgress(sql: JobSql, userId: string, projectId: string,
  subject: Subject, id: string, types: string[],
) {
  const job = await readOwnedWorkerJob(sql, userId, projectId, subject, id, types, { activeOnly: true })
  if (!job) return null
  return {
    timedOut: Boolean(job.expired),
    runId: job.run_id as string | null,
    availability: await readWorkerAvailability(sql, String(job.type)),
  }
}
