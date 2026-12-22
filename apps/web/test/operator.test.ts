import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterEach, expect, test, vi } from 'vitest'
import { freshDb, makeUser } from '../../../packages/db/test/helpers'

const auth = vi.hoisted(() => ({ getUser: vi.fn() }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: async () => ({ auth }) }))

afterEach(() => {
  vi.unstubAllEnvs()
  vi.doUnmock('@/lib/db')
})

test('the verified operator can change timeouts for new claims, even when creation is paused', async () => {
  const db = await freshDb('0025')
  try {
    async function claimGeneration() {
      await db`insert into jobs(type,payload) values ('hyperframes_layers',
        jsonb_build_object('revision_id',gen_random_uuid(),'run_id',gen_random_uuid()))`
      const [job] = await db`select id, worker_deadline_at, extract(epoch from worker_deadline_at-locked_at)::int as seconds
        from claim_worker_job('fixture',array['hyperframes_layers'])`
      return job!
    }
    await db`update generation_policy set settings=jsonb_set(settings,'{cap}','220')`
    const inFlight = await claimGeneration()
    expect(inFlight.seconds).toBe(1200)
    await db.unsafe(readFileSync(new URL('../../../packages/db/migrations/0026_generation_timeouts.sql', import.meta.url), 'utf8'))
    expect((await claimGeneration()).seconds).toBe(1800)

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
    expect(state.settings).toMatchObject({ cap: 220, generationTimeoutMinutes: 30,
      providerIdleTimeoutMinutes: 10, providerResponseTimeoutMinutes: 20 })
    const timeouts = { generationTimeoutMinutes: 45, providerIdleTimeoutMinutes: 12, providerResponseTimeoutMinutes: 25 }
    const save = (from = origin, patch = {}) => POST(new Request(url, { method: 'POST', headers: { origin: from },
      body: JSON.stringify({ version: state.version, settings: { ...state.settings, ...timeouts, generate: false, edit: false, ...patch } }),
    }))
    expect((await save('https://elsewhere.example.test')).status).toBe(403)
    expect((await save(origin, { providerResponseTimeoutMinutes: 9 })).status).toBe(400)
    const saved = await save()
    expect(saved.status).toBe(200)
    expect((await saved.json()).settings).toMatchObject(timeouts)
    expect((await claimGeneration()).seconds).toBe(2700)
    const [original] = await db`select worker_deadline_at from jobs where id=${inFlight.id}`
    expect(original!.worker_deadline_at).toEqual(inFlight.worker_deadline_at)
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
