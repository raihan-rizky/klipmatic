import { beforeEach, expect, test, vi } from 'vitest'

const deps = vi.hoisted(() => ({
  create: vi.fn(),
  sql: vi.fn().mockResolvedValue([]),
  user: { id: 'user-1' } as { id: string; is_anonymous?: boolean } | null,
}))

vi.mock('@/lib/supabase/server', () => ({
  supabaseServer: async () => ({
    auth: { getUser: async () => ({ data: { user: deps.user } }) },
  }),
}))
vi.mock('@/lib/createProject', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/createProject')>(),
  createProjectFromUrl: deps.create,
}))
vi.mock('@/lib/db', () => ({ sql: deps.sql }))

import { POST } from '../app/api/projects/route'
import { ClipSubmissionConflictError } from '@/lib/createProject'

beforeEach(() => {
  deps.user = { id: 'user-1' }
  deps.sql.mockReset().mockResolvedValue([])
  deps.create.mockReset().mockResolvedValue({
    projectId: '00000000-0000-4000-8000-000000000001',
    jobId: '00000000-0000-4000-8000-000000000002',
  })
})

test('project route echoes a safe request id', async () => {
  const response = await POST(
    new Request('http://localhost/api/projects', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-request-id': 'req-project-1' },
      body: JSON.stringify({ url: 'https://youtube.com/watch?v=private' }),
    }),
  )

  expect(response.status).toBe(201)
  expect(response.headers.get('x-request-id')).toBe('req-project-1')
  expect(deps.create).toHaveBeenCalledWith(deps.sql, 'user-1', 'https://youtube.com/watch?v=private', undefined)
})

test('passes the authenticated user and submitted request key to the service', async () => {
  const url = 'https://youtu.be/dQw4w9WgXcQ'
  const requestKey = '00000000-0000-4000-8000-000000000001'
  const response = await POST(new Request('http://localhost/api/projects', {
    method: 'POST', body: JSON.stringify({ url, requestKey }),
  }))

  expect(response.status).toBe(201)
  expect(deps.create).toHaveBeenCalledWith(deps.sql, 'user-1', url, requestKey)
})

test('rejects a malformed request key before writing to the database', async () => {
  const response = await POST(new Request('http://localhost/api/projects', {
    method: 'POST', body: JSON.stringify({ url: 'https://youtu.be/dQw4w9WgXcQ', requestKey: 'invalid' }),
  }))

  expect(response.status).toBe(400)
  expect(await response.json()).toMatchObject({ error: { code: 'INVALID_REQUEST' } })
  expect(deps.sql).not.toHaveBeenCalled()
  expect(deps.create).not.toHaveBeenCalled()
})

test.each([true, false])('checks guest access before creating a project (%s)', async access => {
  deps.user = { id: 'guest-1', is_anonymous: true }
  deps.sql.mockResolvedValueOnce([{ tier: { access } }])
  const url = 'https://youtu.be/dQw4w9WgXcQ'
  const response = await POST(new Request('http://localhost/api/projects', {
    method: 'POST', body: JSON.stringify({ url }),
  }))
  expect(response.status).toBe(access ? 201 : 403)
  if (access) expect(deps.create).toHaveBeenCalledWith(deps.sql, 'guest-1', url, undefined)
  else expect(deps.create).not.toHaveBeenCalled()
})

test('reports a key reused for a different URL as a conflict', async () => {
  deps.create.mockRejectedValueOnce(new ClipSubmissionConflictError())
  const response = await POST(new Request('http://localhost/api/projects', {
    method: 'POST',
    body: JSON.stringify({ url: 'https://youtu.be/dQw4w9WgXcQ', requestKey: '00000000-0000-4000-8000-000000000001' }),
  }))

  expect(response.status).toBe(409)
  expect(await response.json()).toMatchObject({ error: { code: 'REQUEST_CONFLICT' } })
})

test('project failure log is correlated without leaking the submitted URL', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  deps.create.mockRejectedValueOnce(
    Object.assign(new Error('download failed for https://private.example/video'), {
      code: 'UPSTREAM_FAILED',
    }),
  )

  const response = await POST(
    new Request('http://localhost/api/projects', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-request-id': 'req-project-2' },
      body: JSON.stringify({ url: 'https://private.example/video' }),
    }),
  )
  const rendered = log.mock.calls.flat().join('\n')
  log.mockRestore()

  expect(response.status).toBe(500)
  expect(rendered).toContain('req-project-2')
  expect(rendered).toContain('UPSTREAM_FAILED')
  expect(rendered).not.toContain('private.example')
})
