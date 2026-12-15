import postgres from 'postgres'
import { setTimeout as delay } from 'node:timers/promises'
import { createHash, randomUUID } from 'node:crypto'
import { writeWorkerEvent } from '../../../packages/shared/src/workerEvents'
import { claimRenderJob, deferRenderJob, expireRenderJob, failRenderJob, startHeartbeat, LeaseLost, renderJobTypes, type RenderJob } from './queue'
import { processHyperframeJob } from './coordinator'
import { rendererClient, checkRenderer, RendererError } from './renderer'
import { JobExecutionTimeout, RenderCleanupError, runRenderAttempt } from './deadline'
import { storageFromEnv } from './storage'
import { cleanArtifacts } from './cleanup'
import { createPreviewGateway } from './preview/gateway'

const configured = process.env.HYPERFRAMES_RENDERER_URLS?.trim() || process.env.HYPERFRAMES_RENDERER_URL
const previewCleanup = process.env.HYPERFRAMES_WORKER_MODE === 'preview-cleanup'
if ((!previewCleanup && !configured) || !process.env.DATABASE_URL) throw new Error('DATABASE_URL and a HyperFrames renderer URL are required in render mode.')
const endpoints = previewCleanup ? [] : [...new Set(configured!.split(',').map(value => new URL(value.trim()).origin))]
const sql = postgres(process.env.DATABASE_URL, {
  max: Math.max(4, Math.min(20, endpoints.length * 2 + 2)),
  connect_timeout: 5,
  connection: { statement_timeout: 10_000, lock_timeout: 3_000 },
})
const storage = storageFromEnv()
const preview = process.env.HYPERFRAMES_PREVIEW_ORIGIN && process.env.HYPERFRAMES_APP_ORIGIN && process.env.HYPERFRAMES_PREVIEW_SECRET
  ? await createPreviewGateway(sql, storage, { origin: process.env.HYPERFRAMES_PREVIEW_ORIGIN, appOrigin: process.env.HYPERFRAMES_APP_ORIGIN, secret: process.env.HYPERFRAMES_PREVIEW_SECRET }) : null
preview?.listen(Number(process.env.HYPERFRAMES_PREVIEW_PORT ?? 9021), '0.0.0.0')
const instance = (process.env.WORKER_ID ?? 'hyperframes') + '-' + randomUUID()
const stop = new AbortController()
const shutdown = new AbortController()
const drain = () => stop.abort()
process.on('SIGTERM', drain)
process.on('SIGINT', drain)

function log(level: 'INFO' | 'WARN' | 'ERROR', event: string, values?: Record<string, unknown>) {
  writeWorkerEvent('render-worker', level, event, values)
}

async function idle(ms: number) {
  await delay(ms, undefined, { signal: stop.signal }).catch((error: unknown) => {
    if (!stop.signal.aborted) throw error
  })
}

function ignoreLeaseLoss(error: unknown) {
  if (!(error instanceof LeaseLost)) throw error
  return undefined
}

function retryTime(outcome: { status?: unknown; run_after?: unknown } | undefined) {
  return outcome?.status === 'queued' && outcome.run_after instanceof Date ? outcome.run_after.toISOString() : undefined
}

async function runJob(job: RenderJob, renderer: ReturnType<typeof rendererClient>) {
  const ownership = new AbortController()
  const stopHeartbeat = startHeartbeat(sql, job, () => ownership.abort(new LeaseLost('Render ownership changed.')))
  const details = {
    job_id: job.id, job_type: job.type, worker_id: job.workerId, project_id: job.projectId,
    attempt: job.attempts, timeout_sec: job.timeoutSeconds, queue_wait_ms: job.queueWaitMs,
  }
  const started = performance.now()
  log('INFO', 'job.claimed', details)
  try {
    log('INFO', 'job.handler.started', { ...details, phase: 'rendering' })
    await runRenderAttempt(job.remainingMs ?? 900_000, signal => processHyperframeJob(sql, job, { storage, renderer, signal }),
      AbortSignal.any([shutdown.signal, ownership.signal]))
    const [current] = await sql`select status,error_code from jobs where id=${job.id}`
    log(current?.status === 'done' ? 'INFO' : 'WARN', current?.status === 'done' ? 'job.completed' : 'job.failed',
      { ...details, status: current?.status, error_code: current?.error_code, duration_ms: Math.round(performance.now() - started) })
  } catch (error) {
    const failure = error as { code?: string; name?: string }
    const duration = Math.round(performance.now() - started)
    if (failure.code === 'RENDERER_BUSY') {
      await deferRenderJob(sql, job).catch(ignoreLeaseLoss)
      log('INFO', 'job.capacity_wait', { ...details, duration_ms: duration, reason: 'RENDERER_BUSY', feature_limit: 3 })
      return 'renderer_busy'
    } else if (error instanceof JobExecutionTimeout || failure.code === 'RENDER_TIMEOUT' || error instanceof RenderCleanupError) {
      const cleanupConfirmed = error instanceof RendererError && error.cleanupConfirmed
      const outcome = await expireRenderJob(sql, job, cleanupConfirmed, true)
      log('WARN', 'job.execution_timed_out', { ...details, duration_ms: duration, error_code: 'JOB_EXECUTION_TIMEOUT',
        status: outcome?.status, retry_at: retryTime(outcome) })
      if (error instanceof RenderCleanupError) throw error
    } else if (error instanceof LeaseLost) {
      const outcome = await expireRenderJob(sql, job, false)
      log('WARN', outcome ? 'job.execution_timed_out' : 'job.lease_lost',
        { ...details, duration_ms: duration, error_code: outcome ? 'JOB_EXECUTION_TIMEOUT' : 'LEASE_LOST',
          status: outcome?.status, retry_at: retryTime(outcome) })
    } else {
      const code = shutdown.signal.aborted ? 'WORKER_LOST' : 'RENDER_FAILED'
      const outcome = await failRenderJob(sql, job, code).catch(ignoreLeaseLoss)
      log('WARN', outcome?.status === 'queued' ? 'job.retry_scheduled' : 'job.failed',
        { ...details, duration_ms: duration, error_code: code, status: outcome?.status, retry_at: retryTime(outcome) })
    }
  } finally { stopHeartbeat() }
}

async function lane(endpoint: string, index: number) {
  const workerId = instance + ':' + index
  const key = createHash('sha256').update(endpoint).digest('hex')
  const renderer = rendererClient(endpoint)
  let ready = false
  let nextWarning = 0
  async function report() {
    await sql`select report_worker_capacity(${workerId}, ${sql.array(renderJobTypes)}::text[], ${key}, ${ready && !stop.signal.aborted})`
  }
  const heartbeat = setInterval(() => { void report().catch(() => {}) }, 10_000)
  try {
    while (!stop.signal.aborted) {
      try {
        ready = await checkRenderer(endpoint)
        await report()
        if (ready && !stop.signal.aborted) {
          const job = await claimRenderJob(sql, workerId, key)
          if (job) {
            if (stop.signal.aborted) {
              await deferRenderJob(sql, job).catch(ignoreLeaseLoss)
              break
            }
            if (await runJob(job, renderer) !== 'renderer_busy') continue
            ready = false
            await report()
          }
        }
      } catch (error) {
        if (error instanceof RenderCleanupError) throw error
        ready = false
        await report().catch(() => {})
        if (Date.now() >= nextWarning) {
          log('WARN', 'worker.capacity_check_failed', { worker_id: workerId, error_class: (error as Error).name })
          nextWarning = Date.now() + 30_000
        }
      }
      await idle(2000)
    }
  } finally {
    clearInterval(heartbeat)
    ready = false
    await report().catch(() => {})
  }
}

async function recover() {
  while (!stop.signal.aborted) {
    try {
      const recovered = await sql`select * from recover_worker_jobs(${sql.array(renderJobTypes)}::text[])`
      for (const row of recovered) log('WARN', row.code === 'JOB_EXECUTION_TIMEOUT' ? 'job.execution_timed_out' : 'job.worker_lost', {
        job_id: row.job_id, project_id: row.project_id, job_type: row.job_type, worker_id: row.worker_id,
        attempt: row.attempt, error_code: row.code, status: row.status,
        retry_at: row.retry_at instanceof Date ? row.retry_at.toISOString() : undefined,
      })
      const checkpoints = await sql`select q.*, a.available, a.state, a.active_count
        from worker_queue_checkpoint(${sql.array(renderJobTypes)}::text[]) q
        cross join lateral worker_availability(q.job_type) a`
      for (const row of checkpoints) log('INFO', 'job.queue_checkpoint', {
        job_id: row.job_id, project_id: row.project_id, job_type: row.job_type,
        wait_minute: row.wait_minute, available_slots: row.available, active_count: row.active_count,
        status: row.state, feature_limit: 3,
      })
    } catch (error) { log('ERROR', 'worker.recovery.failed', { error_class: (error as Error).name }) }
    await idle(15_000)
  }
}

async function cleanup() {
  while (!stop.signal.aborted) {
    try { await cleanArtifacts(sql, storage) }
    catch (error) { log('ERROR', 'worker.cleanup.failed', { error_class: (error as Error).name }) }
    await idle(60_000)
  }
}

log('INFO', 'worker.started', { worker_id: instance, available_slots: endpoints.length })
try {
  await Promise.all(previewCleanup ? [cleanup()] : [...endpoints.map(lane), recover(), cleanup()])
} finally {
  drain()
  shutdown.abort()
  process.off('SIGTERM', drain)
  process.off('SIGINT', drain)
  preview?.closeAllConnections()
  preview?.close()
  await sql.end({ timeout: 3 })
}
