// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { HistoryList } from '@/components/history/HistoryList'
import type { HistoryEntry } from '@/lib/history'

const router = vi.hoisted(() => ({ refresh: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => router }))

const working: Extract<HistoryEntry, { kind: 'editor' }> = {
  kind: 'editor', id: 'motion', projectId: 'motion', title: 'Pembuka',
  activityAt: '2025-04-19T08:00:00Z', status: 'working', revision: 2,
  href: '/editor?project=motion&revision=pending',
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(working.activityAt))
  router.refresh.mockReset()
})

test('removes each entry at 72 hours, including after returning to a suspended tab', () => {
  const now = Date.now()
  const cutoff = now - 72 * 60 * 60 * 1000
  const older = { ...working, status: 'ready' as const, activityAt: new Date(cutoff + 1000).toISOString() }
  const newer = { ...older, id: 'newer', title: 'Klip baru', activityAt: new Date(cutoff + 4000).toISOString() }
  render(<HistoryList items={[newer, older]} view="editor" />)
  act(() => vi.advanceTimersByTime(999))
  expect(screen.getByText(older.title)).toBeVisible()
  act(() => vi.advanceTimersByTime(1))
  expect(screen.queryByText(older.title)).toBeNull()
  expect(screen.getByText(newer.title)).toBeVisible()

  vi.setSystemTime(now + 5000)
  fireEvent(document, new Event('visibilitychange'))
  expect(screen.queryByText(newer.title)).toBeNull()
  expect(screen.getByText('Belum ada edit tersimpan')).toBeVisible()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

test.each([
  ['ready', 'Siap diedit'],
  ['failed', 'Generasi terhenti'],
] as const)('refreshes working editor history until the server reports %s', (status, label) => {
  const { rerender } = render(<HistoryList items={[working]} view="editor" />)
  expect(screen.getByText('Menyiapkan komposisi · Versi 2')).toBeVisible()
  act(() => vi.advanceTimersByTime(3500))
  expect(router.refresh).toHaveBeenCalledTimes(1)

  const settled = { ...working, status, revision: 3, href: '/editor?project=motion&revision=saved' }
  rerender(<HistoryList items={[settled]} view="editor" />)
  expect(screen.getByText(label + ' · Versi 3')).toBeVisible()
  expect(screen.getByRole('link', { name: 'Lanjutkan edit' })).toHaveAttribute('href', settled.href)
  act(() => vi.advanceTimersByTime(10_500))
  fireEvent.focus(window)
  expect(router.refresh).toHaveBeenCalledTimes(1)
})

test('shares one refresh across working projects and resumes when Riwayat becomes visible', () => {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  const second = { ...working, id: 'second', projectId: 'second' }
  const { unmount } = render(<HistoryList items={[working, second]} view="semua" />)
  act(() => vi.advanceTimersByTime(7000))
  expect(router.refresh).toHaveBeenCalledTimes(0)

  hidden.mockReturnValue(false)
  fireEvent(document, new Event('visibilitychange'))
  expect(router.refresh).toHaveBeenCalledTimes(1)
  act(() => vi.advanceTimersByTime(3500))
  expect(router.refresh).toHaveBeenCalledTimes(2)

  unmount()
  fireEvent.focus(window)
  act(() => vi.advanceTimersByTime(7000))
  expect(router.refresh).toHaveBeenCalledTimes(2)
})

test('uses one request for mixed history and resumes analysis polling after the editor finishes', async () => {
  const analysis: Extract<HistoryEntry, { kind: 'analysis' }> = {
    kind: 'analysis', id: 'clip', projectId: 'clip', title: 'Cuplikan', platform: 'YouTube',
    activityAt: working.activityAt, href: '/projects/clip',
    progress: {
      projectId: 'clip', stage: 'analyze', status: 'running', progress: 20, timeout: null,
      retryAt: null, candidateCount: 0, readyPreviewCount: 0, failedPreviewCount: 0,
    },
  }
  const fetcher = vi.fn(async () => Response.json({
    progress: [{ ...analysis.progress, status: 'done', candidateCount: 2 }],
  }))
  vi.stubGlobal('fetch', fetcher)
  const { rerender } = render(<HistoryList items={[analysis, working]} view="semua" />)
  await act(async () => vi.advanceTimersByTimeAsync(3500))
  expect(router.refresh).toHaveBeenCalledOnce()
  expect(fetcher).toHaveBeenCalledTimes(0)

  rerender(<HistoryList items={[analysis, { ...working, status: 'ready' }]} view="semua" />)
  await act(async () => vi.advanceTimersByTimeAsync(3500))
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(screen.getByText('Analisis selesai')).toBeVisible()
  expect(router.refresh).toHaveBeenCalledOnce()
})
