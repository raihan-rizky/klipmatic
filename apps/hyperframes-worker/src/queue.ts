import type { Sql, TransactionSql } from 'postgres'
import { writeWorkerEvent } from '../../../packages/shared/src/workerEvents'

export const renderJobTypes = ['hyperframes_render', 'hyperframes_validate', 'hyperframes_export']

export interface RenderJob {
  id: string
  workerId: string
  attempts: number
  maxAttempts: number
  userId: string
  projectId: string
  remainingMs?: number
  timeoutSeconds?: number
  queueWaitMs?: number
  type?: 'hyperframes_validate' | 'hyperframes_render' | 'hyperframes_export'
  payload: { revision_id: string; stage_key: string; candidate_hash: string; bundle_key: string; render_only?: boolean; export_id?: string; attempt?: number }
}

export class LeaseLost extends Error { readonly code = 'LEASE_LOST' }

export async function claimRenderJob(sql: Sql, workerId: string, resourceKey?: string): Promise<RenderJob | null> {
  const [row] = await sql`select *, extract(epoch from worker_deadline_at-clock_timestamp())*1000 as remaining_ms,
    worker_deadline_seconds(type) as timeout_seconds
    from claim_worker_job(${workerId}, ${sql.array(renderJobTypes)}::text[], ${resourceKey ?? null})`
  return row ? {
    id: String(row.id), type: row.type, workerId, attempts: Number(row.attempts), maxAttempts: Number(row.max_attempts),
    userId: String(row.user_id), projectId: String(row.project_id), payload: row.payload,
    remainingMs: Number(row.remaining_ms), timeoutSeconds: Number(row.timeout_seconds), queueWaitMs: Number(row.worker_wait_ms),
  } : null
}

export async function withLease<T>(sql: Sql, job: RenderJob, action: (tx: TransactionSql) => Promise<T>): Promise<T> {
  return sql.begin(async tx => {
    const [current] = await tx`select worker_deadline_at from jobs where id = ${job.id} and locked_by = ${job.workerId}
      and attempts = ${job.attempts} and status = 'running'
      and (worker_deadline_at is null or worker_deadline_at > clock_timestamp()) for update`
    if (!current) throw new LeaseLost('This render claim has been replaced.')
    const result = await action(tx)
    if (current.worker_deadline_at) {
      const [deadline] = await tx`select ${current.worker_deadline_at}::timestamptz > clock_timestamp() as valid`
      if (!deadline?.valid) throw new LeaseLost('The render claim expired during publication.')
    }
    return result
  }) as Promise<T>
}

export async function completeRenderJob(tx: TransactionSql, job: RenderJob): Promise<void> {
  await tx`update jobs set status = 'done', progress = 100, locked_at = null, locked_by = null, updated_at = now() where id = ${job.id}`
}

export async function failRenderJob(sql: Sql, job: RenderJob, code: string, terminal = false) {
  return withLease(sql, job, async tx => {
    const finished = terminal || job.attempts >= Math.min(3, job.maxAttempts)
    const message = code === 'COMPOSITION_INVALID' ? 'This composition could not be validated after one repair. Edit the prompt or retry generation.' : 'Rendering could not complete. Retry the render from this saved source.'
    const [outcome] = await tx`update jobs set status = ${finished ? 'failed' : 'queued'}, error_code = ${code}, error_msg = ${message}, locked_at = null, locked_by = null, run_after = now() + ${60 * 5 ** Math.max(0, job.attempts - 1)} * interval '1 second', updated_at = clock_timestamp(),
      queue_checkpoint=0, worker_queue_ready_at=null,
      worker_cleanup_until=case when ${code}='WORKER_LOST' then clock_timestamp()+interval '15 seconds' end
      where id = ${job.id} returning status,run_after`
    if (job.type === 'hyperframes_export') {
      await tx`update hyperframe_exports set status=${finished ? 'failed' : 'queued'},
        error_message=${finished ? 'Render gagal. Coba lagi dari Video tersimpan.' : null}
        where id=${job.payload.export_id ?? null} and attempt=${job.payload.attempt ?? null} and status in ('queued','rendering')`
    } else if (finished) {
      await tx`update hyperframe_revisions set source_status = case when source_status = 'ready' then 'ready' else 'failed' end, render_status = 'failed', error_code = ${code}, error_message = ${message}, updated_at = now() where id = ${job.payload.revision_id} and project_id = ${job.projectId} and render_status <> 'ready'`
      await tx`update hyperframe_projects set active_revision_id = null, updated_at = now() where project_id = ${job.projectId} and active_revision_id = ${job.payload.revision_id}`
      await tx`update hyperframe_revision_inputs set hold_until = null where revision_id = ${job.payload.revision_id}`
    }
    return outcome
  })
}

export async function deferRenderJob(sql: Sql, job: RenderJob): Promise<void> {
  await withLease(sql, job, async tx => {
    const [deferred] = await tx`select * from defer_worker_job(${job.id},${job.workerId},${job.attempts})`
    if (!deferred) throw new LeaseLost('The render claim could not be deferred.')
    if (job.type === 'hyperframes_export') {
      await tx`update hyperframe_exports set status='queued'
        where id=${job.payload.export_id ?? null} and attempt=${job.payload.attempt ?? null} and status='rendering'`
    }
  })
}

export async function expireRenderJob(sql: Sql, job: RenderJob, cleanupConfirmed: boolean, observedTimeout = false) {
  return (await sql`select status,run_after from settle_worker_job(${job.id},'JOB_EXECUTION_TIMEOUT',
    ${job.workerId},${job.attempts},${cleanupConfirmed},observed_timeout => ${observedTimeout})`)[0]
}

export function startHeartbeat(sql: Sql, job: RenderJob, onLeaseLost: () => void): () => void {
  let pending = false
  const timer = setInterval(async () => {
    if (pending) return
    pending = true
    try {
      const [row] = await sql`update jobs set locked_at = now(), updated_at = now()
        where id=${job.id} and locked_by=${job.workerId} and attempts=${job.attempts} and status='running'
          and (worker_deadline_at is null or worker_deadline_at > clock_timestamp()) returning id`
      if (!row) onLeaseLost()
    } catch (error) {
      writeWorkerEvent('render-worker', 'WARN', 'job.heartbeat_failed', {
        job_id: job.id, worker_id: job.workerId, attempt: job.attempts, error_class: (error as Error).name,
      })
      onLeaseLost()
    }
    finally { pending = false }
  }, 20_000)
  return () => clearInterval(timer)
}
