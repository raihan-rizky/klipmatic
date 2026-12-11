import { createServer } from 'node:http'
import { runComposition, CompositionError } from './runtime'
import { RUNTIME_VERSION } from './trusted'
import { RUNTIME_ID } from '../../../packages/hyperframes/src/runtimeIdentity'

let busy = false
const server = createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Cache-Control', 'no-store')
  if (req.method === 'GET' && req.url === '/health') { res.end(JSON.stringify({ ok: true, runtime: RUNTIME_VERSION, runtimeId: RUNTIME_ID, busy })); return }
  if (req.method !== 'POST' || req.url !== '/render') { res.writeHead(404); res.end('{}'); return }
  if (busy) { res.writeHead(503); res.end('{"code":"RENDERER_BUSY"}'); return }
  busy = true
  try {
    const chunks: Buffer[] = []
    let length = 0
    for await (const chunk of req) {
      length += chunk.length
      if (length > 72 * 1024 * 1024) { res.writeHead(413); res.end('{"code":"BUNDLE_TOO_LARGE"}'); req.destroy(); return }
      chunks.push(chunk)
    }
    const result = await runComposition(JSON.parse(Buffer.concat(chunks).toString('utf8')))
    res.end(JSON.stringify(result))
  } catch (error) {
    const composition = error instanceof CompositionError || (error as any)?.code === 'BUNDLE_INVALID'
    res.writeHead(composition ? 422 : 500)
    res.end(JSON.stringify({ code: composition ? 'COMPOSITION_INVALID' : 'RENDER_FAILED', message: composition ? String((error as Error).message).slice(0, 1500) : 'Rendering could not complete. Retry this render.' }))
    process.stderr.write(JSON.stringify({ event: 'render.failed', code: composition ? 'COMPOSITION_INVALID' : 'RENDER_FAILED', error: (error as Error).name }) + '\n')
  } finally { busy = false }
})
server.requestTimeout = 30_000
server.headersTimeout = 10_000
server.listen(Number(process.env.PORT ?? 9020), '0.0.0.0')
