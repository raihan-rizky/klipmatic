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
    supabase: { channel: vi.fn(() => channel), removeChannel: vi.fn() },
  }
})

vi.mock('next/navigation', () => ({ useRouter: () => deps.router }))
vi.mock('@/lib/supabase/client', () => ({ supabaseBrowser: () => deps.supabase }))

afterEach(() => {
  cleanup()
  deps.router.refresh.mockClear()
  deps.channel.on.mockClear()
  vi.useRealTimers()
})

test('refreshes for terminal per-candidate and legacy preview jobs', () => {
  render(<PreviewRenderRefresh projectId="project-1" hasIncompletePreviews />)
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
