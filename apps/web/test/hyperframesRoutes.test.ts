import { randomUUID } from 'node:crypto'
import { afterEach, expect, test, vi } from 'vitest'

vi.mock('../lib/db', () => ({ sql: {} }))
vi.mock('../lib/auth/currentUser', () => ({ currentAppUser: vi.fn(async () => ({ id: 'owner' })) }))
vi.mock('../lib/hyperframes/projects', () => ({ createHyperframeProject: vi.fn(async () => ({ projectId: 'created' })), getHyperframeProject: vi.fn(), saveHyperframeDraft: vi.fn() }))
vi.mock('../lib/hyperframes/revisions', () => ({ submitHyperframeRevision: vi.fn(), retryHyperframeGeneration: vi.fn(), retryHyperframeRender: vi.fn() }))

import { POST, PATCH } from '../app/api/hyperframes/projects/[[...path]]/route'
import { createHyperframeProject, saveHyperframeDraft } from '../lib/hyperframes/projects'
import { HyperframeError } from '../lib/hyperframes/errors'
import { currentAppUser } from '../lib/auth/currentUser'

afterEach(() => { vi.clearAllMocks(); vi.unstubAllEnvs() })

test('signed-out users cannot create a Hyperframes project', async () => {
  vi.mocked(currentAppUser).mockResolvedValueOnce(null)
  const response = await POST(new Request('http://localhost/api/hyperframes/projects', { method: 'POST', body: JSON.stringify({ requestKey: randomUUID() }) }), { params: Promise.resolve({}) })
  expect(response.status).toBe(401)
  expect((await response.json()).error.code).toBe('UNAUTHORIZED')
  expect(createHyperframeProject).not.toHaveBeenCalled()
})

test('mutations accept the configured public app origin behind a proxy', async () => {
  vi.stubEnv('HYPERFRAMES_APP_ORIGIN', 'http://127.0.0.1:3107')
  const response = await POST(new Request('http://localhost:3107/api/hyperframes/projects', { method: 'POST', body: JSON.stringify({ requestKey: randomUUID() }), headers: { origin: 'http://127.0.0.1:3107' } }), { params: Promise.resolve({}) })
  expect(response.status).toBe(201)
  const denied = await POST(new Request('http://localhost:3107/api/hyperframes/projects', { method: 'POST', body: '{}', headers: { origin: 'https://unrelated.test', 'x-forwarded-host': 'unrelated.test' } }), { params: Promise.resolve({}) })
  expect(denied.status).toBe(403)
})

test('creation uses the current app identity and keeps a request id', async () => {
  const key = randomUUID()
  const response = await POST(new Request('http://localhost/api/hyperframes/projects', { method: 'POST', body: JSON.stringify({ requestKey: key }), headers: { 'x-request-id': 'hf-route' } }), { params: Promise.resolve({}) })
  expect(response.status).toBe(201)
  expect(createHyperframeProject).toHaveBeenCalledWith({}, 'owner', key)
  expect(response.headers.get('x-request-id')).toBe('hf-route')
})

test('cross-origin mutations and oversized bodies never call the service', async () => {
  const origin = await POST(new Request('http://localhost/api/hyperframes/projects', { method: 'POST', body: '{}', headers: { origin: 'https://unrelated.test' } }), { params: Promise.resolve({}) })
  expect(origin.status).toBe(403)
  const size = await POST(new Request('http://localhost/api/hyperframes/projects', { method: 'POST', body: JSON.stringify({ prompt: 'x'.repeat(25000) }) }), { params: Promise.resolve({}) })
  expect(size.status).toBe(413)
  expect(createHyperframeProject).not.toHaveBeenCalled()
})

test('draft conflicts remain actionable HTTP conflicts', async () => {
  vi.mocked(saveHyperframeDraft).mockRejectedValueOnce(new HyperframeError('DRAFT_CONFLICT', 'Reload this draft.', 409))
  const response = await PATCH(new Request('http://localhost/api/hyperframes/projects/id', { method: 'PATCH', body: JSON.stringify({ draft: {}, expectedVersion: 0 }) }), { params: Promise.resolve({ path: ['id'] }) })
  expect(response.status).toBe(409)
  expect((await response.json()).error.code).toBe('DRAFT_CONFLICT')
})
