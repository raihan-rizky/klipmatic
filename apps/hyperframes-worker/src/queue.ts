import type { Sql, TransactionSql } from 'postgres'

export interface RenderJob {
  id: string
  workerId: string
  attempts: number
  maxAttempts: number
  userId: string
  projectId: string
  type?: 'hyperframes_validate' | 'hyperframes_render' | 'hyperframes_export'
  payload: { revision_id: string; stage_key: string; candidate_hash: string; bundle_key: string; render_only?: boolean; export_id?: string; attempt?: number }
}

export class LeaseLost extends Error { readonly code = 'LEASE_LOST' }

export async function claimRenderJob(sql: Sql, workerId: string): Promise<RenderJob | null> {
  const [row] = await sql`update jobs set status = 'running', locked_by = ${workerId}, locked_at = now(), attempts = attempts + 1, updated_at = now() where id = (select id from jobs
    where type in ('hyperframes_render','hyperframes_validate','hyperframes_export') and status = 'queued' and run_after <= now()
    order by priority desc, id for update skip locked limit 1) returning *`
  return row ? { id: String(row.id), type: row.type, workerId, attempts: Number(row.attempts), maxAttempts: Number(row.max_attempts), userId: String(row.user_id), projectId: String(row.project_id), payload: row.payload } : null
}

export async function withLease<T>(sql: Sql, job: RenderJob, action: (tx: TransactionSql) => Promise<T>): Promise<T> {
  return sql.begin(async tx => {
    const [current] = await tx`select id from jobs where id = ${job.id} and locked_by = ${job.workerId} and attempts = ${job.attempts} and status = 'running' for update`
    if (!current) throw new LeaseLost('This render claim has been replaced.')
    return action(tx)
  }) as Promise<T>
}

export async function completeRenderJob(tx: TransactionSql, job: RenderJob): Promise<void> {
  await tx`update jobs set status = 'done', progress = 100, locked_at = null, locked_by = null, updated_at = now() where id = ${job.id}`
}

export async function failRenderJob(sql: Sql, job: RenderJob, code: string, terminal = false): Promise<void> {
  await withLease(sql, job, async tx => {
    const finished = terminal || job.attempts >= job.maxAttempts
    const message = code === 'COMPOSITION_INVALID' ? 'This composition could not be validated after one repair. Edit the prompt or retry generation.' : 'Rendering could not complete. Retry the render from this saved source.'
    await tx`update jobs set status = ${finished ? 'failed' : 'queued'}, error_code = ${code}, error_msg = ${message}, locked_at = null, locked_by = null, run_after = now() + ${60 * 5 ** Math.max(0, job.attempts - 1)} * interval '1 second', updated_at = now() where id = ${job.id}`
    if (finished && job.type === 'hyperframes_export') {
      await tx`update hyperframe_exports set status='failed',error_message='Render gagal. Coba lagi dari Video tersimpan.'
        where id=${job.payload.export_id ?? null} and attempt=${job.payload.attempt ?? null} and status in ('queued','rendering')`
    } else if (finished) {
      await tx`update hyperframe_revisions set source_status = case when source_status = 'ready' then 'ready' else 'failed' end, render_status = 'failed', error_code = ${code}, error_message = ${message}, updated_at = now() where id = ${job.payload.revision_id} and project_id = ${job.projectId} and render_status <> 'ready'`
      await tx`update hyperframe_projects set active_revision_id = null, updated_at = now() where project_id = ${job.projectId} and active_revision_id = ${job.payload.revision_id}`
      await tx`update hyperframe_revision_inputs set hold_until = null where revision_id = ${job.payload.revision_id}`
    }
  })
}

export function startHeartbeat(sql: Sql, job: RenderJob): () => void {
  let pending = false
  const timer = setInterval(async () => {
    if (pending) return
    pending = true
    try { await sql`update jobs set locked_at = now(), updated_at = now() where id = ${job.id} and locked_by = ${job.workerId} and attempts = ${job.attempts} and status = 'running'` }
    catch { process.stderr.write('{"event":"hyperframes.heartbeat.failed"}\n') }
    finally { pending = false }
  }, 20_000)
  return () => clearInterval(timer)
}
