import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Server } from 'node:http'
import type { Sql } from 'postgres'
import { randomUUID } from 'node:crypto'
import { createPreviewGateway } from '../src/preview/gateway'
import { mintPreviewCapability } from '../../../packages/hyperframes/src/previewCapability'
import { bundleHash } from '../../../packages/hyperframes/src/server'
import type { SourceBundle } from '../../../packages/hyperframes/src/contracts'

const secret = 'isolated-preview-boundary-test-signing-key'
const projectId = randomUUID()
const revisionId = randomUUID()
const appOrigin = 'http://localhost:3100'
const bundle: SourceBundle = { version: 1, files: { 'index.html': '<!doctype html><html><body>Preview</body></html>' }, assets: [], output: { width: 1080, height: 1080, fps: 30, duration: 10 } }
const sourceHash = bundleHash(bundle)
let server: Server
let origin: string
let active = true
const scope = { projectId, revisionId, sourceHash, parentOrigin: appOrigin, nonce: 'a'.repeat(32) }

beforeAll(async () => {
  const sql = (async (_strings: TemplateStringsArray, ...values: unknown[]) => active && values[0] === revisionId && values[1] === projectId && values[2] === sourceHash ? [{ source_key: 'sealed.json' }] : []) as unknown as Sql
  server = await createPreviewGateway(sql, { get: async () => Buffer.from(JSON.stringify(bundle)), put: async () => {}, delete: async () => {} }, { origin: 'http://127.0.0.1:9021', appOrigin, secret })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
})
afterAll(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())) })

test('serves only capability-scoped sealed files with an opaque sandbox', async () => {
  const token = mintPreviewCapability(scope, secret)
  const player = await fetch(`${origin}/preview/${token}/_player.html`)
  expect(player.status).toBe(200)
  expect(player.headers.get('content-security-policy')).toContain('sandbox allow-scripts')
  expect(player.headers.get('content-security-policy')).toContain(`frame-ancestors ${appOrigin}`)
  expect(player.headers.get('access-control-allow-credentials')).toBeNull()
  expect(player.headers.get('cache-control')).toBe('private, no-store')
  expect(player.headers.get('set-cookie')).toBeNull()
  const source = await fetch(`${origin}/preview/${token}/index.html`)
  expect(source.status).toBe(200)
  expect(source.headers.get('content-security-policy')).not.toContain('frame-ancestors')
  expect(await source.text()).toContain(`/preview/${token}/runtime/gsap.js`)
  const head = await fetch(`${origin}/preview/${token}/index.html`, { method: 'HEAD' })
  expect(head.status).toBe(200)
  expect(await head.text()).toBe('')
})

test('rejects tampering, expired access, wrong revisions, traversal and unlisted paths', async () => {
  const good = mintPreviewCapability(scope, secret)
  const expired = mintPreviewCapability(scope, secret, Date.now() - 301000)
  const wrong = mintPreviewCapability({ ...scope, revisionId: randomUUID() }, secret)
  for (const path of [`${good}x/index.html`, `${expired}/index.html`, `${wrong}/index.html`, `${good}/%2e%2e/secret`, `${good}/styles/missing.css`, `${good}/index.html?other=1`]) {
    expect((await fetch(`${origin}/preview/${path}`)).status).toBe(404)
  }
  expect((await fetch(`${origin}/preview/${good}/index.html`, { method: 'POST' })).status).toBe(405)
})

test('checks revision availability even when its bundle is cached', async () => {
  const token = mintPreviewCapability(scope, secret)
  expect((await fetch(`${origin}/preview/${token}/index.html`)).status).toBe(200)
  active = false
  try { expect((await fetch(`${origin}/preview/${token}/index.html`)).status).toBe(404) } finally { active = true }
})
