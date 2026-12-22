// @vitest-environment jsdom

import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { PreviewRenderRefresh } from '@/components/PreviewRenderRefresh'

const deps = vi.hoisted(() => {
  const channel = { on: vi.fn(), subscribe: vi.fn() }
  channel.on.mockReturnValue(channel)
  channel.subscribe.mockReturnValue(channel)
  return {
    router: { refresh: vi.fn() },
    channel,
    supabase: {
      auth: { getSession: vi.fn().mockResolvedValue({ data: { session: { access_token: 'project-owner' } } }) },
      realtime: { setAuth: vi.fn().mockResolvedValue(undefined) },
      channel: vi.fn(() => channel),
      removeChannel: vi.fn(),
    },
  }
})

vi.mock('next/navigation', () => ({ useRouter: () => deps.router }))
vi.mock('@/lib/supabase/client', () => ({ supabaseBrowser: () => deps.supabase }))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.useRealTimers()
})

test('refreshes for terminal per-candidate and legacy preview jobs', async () => {
  render(<PreviewRenderRefresh projectId="project-1" hasIncompletePreviews />)
  await act(async () => {})
  const onJobUpdate = deps.channel.on.mock.calls[0]![2]
  onJobUpdate({ new: { type: 'analyze', status: 'done' } })
  onJobUpdate({ new: { type: 'render_candidate_preview', status: 'running' } })
  expect(deps.router.refresh).toHaveBeenCalledTimes(0)
  onJobUpdate({ new: { type: 'render_candidate_preview', status: 'failed' } })
  onJobUpdate({ new: { type: 'render_previews', status: 'done' } })
  expect(deps.router.refresh).toHaveBeenCalledTimes(2)
})

test('refreshes active previews without Realtime and stops when the active work ends', () => {
  vi.useFakeTimers()
  const { rerender } = render(<PreviewRenderRefresh projectId="project-1" hasIncompletePreviews />)
  act(() => vi.advanceTimersByTime(3000))
  expect(deps.router.refresh).toHaveBeenCalledOnce()
  rerender(<PreviewRenderRefresh projectId="project-1" hasIncompletePreviews={false} />)
  act(() => vi.advanceTimersByTime(6000))
  expect(deps.router.refresh).toHaveBeenCalledOnce()
})

test('waits for the signed-in owner token before subscribing to job updates', async () => {
  let finishAuth!: () => void
  deps.supabase.realtime.setAuth.mockImplementationOnce(() => new Promise<void>(resolve => { finishAuth = resolve }))

  render(<PreviewRenderRefresh projectId="private-project" hasIncompletePreviews />)
  await act(async () => {})

  expect(deps.channel.subscribe).not.toHaveBeenCalled()
  expect(deps.supabase.realtime.setAuth).toHaveBeenCalledWith('project-owner')
  await act(async () => { finishAuth() })
  expect(deps.channel.subscribe).toHaveBeenCalledOnce()
})
