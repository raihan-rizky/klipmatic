import { createServer } from 'node:http'
import { runComposition, CompositionError, RenderDeadlineError, RenderCleanupTimeout } from './runtime'
import { RUNTIME_VERSION } from './trusted'
import { RUNTIME_ID } from '../../../packages/hyperframes/src/runtimeIdentity'
import { writeWorkerEvent } from '../../../packages/shared/src/workerEvents'

let busy = false
let restarting = false
const server = createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Cache-Control', 'no-store')
  if (req.method === 'GET' && req.url === '/health') { res.end(JSON.stringify({ ok: true, runtime: RUNTIME_VERSION, runtimeId: RUNTIME_ID, busy })); return }
  if (req.method !== 'POST' || req.url !== '/render') { res.writeHead(404); res.end('{}'); return }
  if (busy) { res.writeHead(503); res.end('{"code":"RENDERER_BUSY"}'); return }
  busy = true
  const controller = new AbortController()
  const cancel = () => { if (!res.writableEnded) controller.abort() }
  res.once('close', cancel)
  const rawId = req.headers['x-job-id']
  const rawAttempt = req.headers['x-job-attempt']
  const scope = {
    job_id: typeof rawId === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(rawId) ? rawId : undefined,
    attempt: typeof rawAttempt === 'string' && /^[1-9]\d{0,2}$/.test(rawAttempt) ? Number(rawAttempt) : undefined,
    timeout_sec: 600,
  }
  const started = performance.now()
  writeWorkerEvent('renderer', 'INFO', 'render.started', scope)
  try {
    const chunks: Buffer[] = []
    let length = 0
    for await (const chunk of req) {
      length += chunk.length
      if (length > 72 * 1024 * 1024) { res.writeHead(413); res.end('{"code":"BUNDLE_TOO_LARGE"}'); req.destroy(); return }
      chunks.push(chunk)
    }
    const result = await runComposition(JSON.parse(Buffer.concat(chunks).toString('utf8')), { signal: controller.signal })
    res.end(JSON.stringify(result))
    writeWorkerEvent('renderer', 'INFO', 'render.completed', { ...scope, duration_ms: Math.round(performance.now() - started) })
  } catch (error) {
    const composition = error instanceof CompositionError || (error as any)?.code === 'BUNDLE_INVALID'
    const hitDeadline = error instanceof RenderDeadlineError
    const cleanupFailed = error instanceof RenderCleanupTimeout
    const code = cleanupFailed ? 'RENDER_CLEANUP_TIMEOUT' : hitDeadline ? 'RENDER_TIMEOUT' : composition ? 'COMPOSITION_INVALID'
      : controller.signal.aborted ? 'RENDER_CANCELLED' : 'RENDER_FAILED'
    if (!res.destroyed && !res.writableEnded) {
      res.writeHead(composition ? 422 : hitDeadline || cleanupFailed ? 504 : 500)
      res.end(JSON.stringify({ code, message: composition ? String((error as Error).message).slice(0, 1500) : 'Rendering could not complete. Retry this render.' }))
    }
    writeWorkerEvent('renderer', 'WARN', cleanupFailed ? 'render.cleanup_failed' : hitDeadline ? 'render.timed_out' : 'render.failed',
      { ...scope, duration_ms: Math.round(performance.now() - started), error_code: code, error_class: (error as Error).name,
        ...(hitDeadline || controller.signal.aborted ? { status: cleanupFailed ? 'restart' : 'cleaned' } : {}) })
    if (cleanupFailed) {
      restarting = true
      setTimeout(() => process.exit(1), 250).unref()
    }
  } finally {
    res.off('close', cancel)
    busy = restarting
  }
})
server.requestTimeout = 30_000
server.headersTimeout = 10_000
server.listen(Number(process.env.PORT ?? 9020), '0.0.0.0')
