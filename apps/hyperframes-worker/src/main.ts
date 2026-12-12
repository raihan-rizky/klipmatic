import postgres from 'postgres'
import { setTimeout as delay } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { claimRenderJob, failRenderJob, startHeartbeat, LeaseLost } from './queue'
import { processHyperframeJob } from './coordinator'
import { rendererClient, checkRenderer } from './renderer'
import { storageFromEnv } from './storage'
import { cleanArtifacts } from './cleanup'
import { createPreviewGateway } from './preview/gateway'

const endpoint = process.env.HYPERFRAMES_RENDERER_URL
if (!endpoint || !process.env.DATABASE_URL) throw new Error('DATABASE_URL and HYPERFRAMES_RENDERER_URL are required.')
await checkRenderer(endpoint)
const sql = postgres(process.env.DATABASE_URL, { max: 4 })
const storage = storageFromEnv()
const renderer = rendererClient(endpoint)
const preview = process.env.HYPERFRAMES_PREVIEW_ORIGIN && process.env.HYPERFRAMES_APP_ORIGIN && process.env.HYPERFRAMES_PREVIEW_SECRET
  ? await createPreviewGateway(sql, storage, { origin: process.env.HYPERFRAMES_PREVIEW_ORIGIN, appOrigin: process.env.HYPERFRAMES_APP_ORIGIN, secret: process.env.HYPERFRAMES_PREVIEW_SECRET }) : null
preview?.listen(Number(process.env.HYPERFRAMES_PREVIEW_PORT ?? 9021), '0.0.0.0')
const workerId = process.env.WORKER_ID ?? `hyperframes-${randomUUID()}`
let stopping = false
let cleanupAt = 0
process.on('SIGTERM', () => { stopping = true })
process.on('SIGINT', () => { stopping = true })

try {
  while (!stopping) {
    if (Date.now() >= cleanupAt) {
      try { await cleanArtifacts(sql, storage) } catch { process.stderr.write('{"event":"hyperframes.cleanup.failed"}\n') }
      cleanupAt = Date.now() + 60_000
    }
    const job = await claimRenderJob(sql, workerId)
    if (!job) { await delay(2000); continue }
    const stopHeartbeat = startHeartbeat(sql, job)
    const started = Date.now()
    try {
      await processHyperframeJob(sql, job, { storage, renderer })
      process.stdout.write(JSON.stringify({ event: 'hyperframes.job.completed', job_id: job.id, duration_ms: Date.now() - started }) + '\n')
    } catch (error) {
      if (!(error instanceof LeaseLost)) await failRenderJob(sql, job, 'RENDER_FAILED').catch(() => {})
      process.stderr.write(JSON.stringify({ event: 'hyperframes.job.failed', job_id: job.id, code: error instanceof LeaseLost ? 'LEASE_LOST' : 'RENDER_FAILED' }) + '\n')
    } finally { stopHeartbeat() }
  }
} finally { preview?.closeAllConnections(); preview?.close(); await sql.end() }
