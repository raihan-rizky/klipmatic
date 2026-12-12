import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const state = vi.hoisted(() => ({
  user: null as { id: string; email: string } | null,
  guestId: undefined as string | undefined,
  cookies: vi.fn(),
}))
vi.mock('@/lib/supabase/server', () => ({
  supabaseServer: async () => ({ auth: { getUser: async () => ({ data: { user: state.user } }) } }),
}))
vi.mock('next/headers', () => ({ cookies: state.cookies }))

import { currentAppUser, GUEST_EMAIL } from '../lib/auth/currentUser'

const id = '3b7dcd6e-cbea-40ea-8413-84971077bc78'
beforeEach(() => {
  state.user = null
  state.guestId = id
  state.cookies.mockReset().mockImplementation(async () => ({ get: () => ({ value: state.guestId }) }))
  vi.stubEnv('ALLOW_GUEST_ACCESS', 'false')
})
afterEach(() => vi.unstubAllEnvs())

test('a guest cookie cannot authenticate a production request', async () => {
  expect(await currentAppUser()).toBeNull()
  expect(state.cookies).not.toHaveBeenCalled()
})

test('a verified login takes precedence over guest mode', async () => {
  state.user = { id, email: 'owner@example.test' }
  expect(await currentAppUser()).toEqual({ ...state.user, guest: false })
  expect(state.cookies).not.toHaveBeenCalled()
})

test('development guest access requires an explicit opt-in and valid UUID', async () => {
  vi.stubEnv('ALLOW_GUEST_ACCESS', 'true')
  expect(await currentAppUser()).toEqual({ id, email: GUEST_EMAIL, guest: true })
  state.guestId = 'invalid-cookie'
  expect(await currentAppUser()).toBeNull()
  state.guestId = undefined
  expect(await currentAppUser()).toBeNull()
})
