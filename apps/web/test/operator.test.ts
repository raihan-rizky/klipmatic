import { randomUUID } from 'node:crypto'
import { afterEach, expect, test, vi } from 'vitest'
import { freshDb, makeUser } from '../../../packages/db/test/helpers'

const auth = vi.hoisted(() => ({ getUser: vi.fn() }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: async () => ({ auth }) }))

afterEach(() => {
  vi.unstubAllEnvs()
  vi.doUnmock('@/lib/db')
})

test('operator routes check the current account on every read and save, even when creation is paused', async () => {
  const db = await freshDb()
  try {
    vi.doMock('@/lib/db', () => ({ sql: db }))
    const { GET, POST } = await import('../app/api/operator/route')
    const { GET: balance } = await import('../app/api/generation/route')
    const email = 'owner@example.test'
    const id = await makeUser(db, email)
    const user = { id, email, email_confirmed_at: new Date().toISOString(), is_anonymous: false }
    vi.stubEnv('KLIPMATIC_OPERATOR_EMAIL', email)
    vi.stubEnv('KLIPMATIC_OPERATOR_USER_ID', id)
    const origin = 'https://app.example.test'
    vi.stubEnv('HYPERFRAMES_APP_ORIGIN', origin)
    const url = origin + '/api/operator'
    auth.getUser.mockResolvedValue({ data: { user }, error: null })
    const response = await GET(new Request(url))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toContain('no-store')
    const state = await response.json()
    expect(JSON.stringify(state)).not.toContain(email)
    const body = JSON.stringify({ version: state.version, settings: { ...state.settings, generate: false, edit: false } })
    const save = (from = origin) => POST(new Request(url, { method: 'POST', body, headers: { origin: from } }))
    expect((await save('https://elsewhere.example.test')).status).toBe(403)
    expect((await save()).status).toBe(200)
    const read = () => balance(new Request(origin + '/api/generation')).then(result => result.json())
    expect((await read()).balance).toMatchObject({ unlimited: true, tier: { generate: true, edit: true } })
    for (const switched of [{ ...user, id: randomUUID() }, { ...user, email: 'other@example.test' },
      { ...user, is_anonymous: true }, { ...user, email_confirmed_at: null }, null]) {
      auth.getUser.mockResolvedValue({ data: { user: switched }, error: null })
      expect((await GET(new Request(url))).status).toBe(403)
      expect((await save()).status).toBe(403)
      expect((await read()).balance.unlimited).toBe(false)
    }
    auth.getUser.mockRejectedValueOnce(new Error('offline'))
    expect((await GET(new Request(url))).status).toBe(403)
    expect(await db`select version from generation_history`).toHaveLength(1)
  } finally {
    await db.end()
  }
}, 120000)
