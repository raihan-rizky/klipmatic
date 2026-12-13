// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { useHyperframeProject } from '../components/hyperframes/useHyperframeProject'
import { DEFAULT_DRAFT, type HyperframeProjectDto } from '../lib/hyperframes/types'

const draft = { ...DEFAULT_DRAFT, prompt: 'A quiet morning.' }
const initial: HyperframeProjectDto = { id: 'project', title: 'Morning', draft, draftVersion: 1, activeRevisionId: null, selectedRevisionId: null, revisions: [] }
afterEach(() => { cleanup(); vi.unstubAllGlobals(); sessionStorage.clear() })

test('recovers the exact outstanding submission after a remount', async () => {
  let writes = 0
  const submissions: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit = {}) => {
    if (init.method !== 'POST') return Response.json(initial)
    submissions.push(String(init.body))
    if (++writes === 1) throw new TypeError('lost acknowledgement')
    return Response.json({ revisionId: 'revision', jobId: 'job' })
  }))
  const acknowledged = vi.fn()
  const options = { ownerId: 'owner', onRevisionSubmitted: acknowledged }
  const first = renderHook(() => useHyperframeProject(initial, initial.id, options))
  await act(async () => { await first.result.current.generate() })
  first.unmount()
  const reopened = renderHook(() => useHyperframeProject(initial, initial.id, options))
  await act(async () => { await reopened.result.current.generate() })
  expect(submissions).toHaveLength(2)
  expect(submissions[1]).toBe(submissions[0])
  expect(acknowledged).toHaveBeenCalledWith(initial.id, 'revision')
})

test('polling a newer server draft cannot let local edits bypass a version conflict', async () => {
  const fetcher = vi.fn(async (_url: string, init: RequestInit = {}) => init.method === 'PATCH'
    ? Response.json({ error: { code: 'DRAFT_CONFLICT', message: 'Reload the saved draft.' } }, { status: 409 })
    : Response.json({ ...initial, draft: { ...draft, prompt: 'Another tab' }, draftVersion: 9 }))
  vi.stubGlobal('fetch', fetcher)
  const { result } = renderHook(() => useHyperframeProject(initial))
  await waitFor(() => expect(result.current.project?.draftVersion).toBe(9))
  act(() => result.current.edit({ prompt: 'My local edit' }))
  await waitFor(() => expect(result.current.error?.code).toBe('DRAFT_CONFLICT'), { timeout: 2500 })
  const save = fetcher.mock.calls.find(([, init]) => init?.method === 'PATCH')!
  expect(JSON.parse(save[1]!.body as string).expectedVersion).toBe(1)
  expect(result.current.draft.prompt).toBe('My local edit')
})

test('an uncertain submission reuses the same request key and frozen body', async () => {
  let attempts = 0
  const fetcher = vi.fn(async (_url: string, init: RequestInit = {}) => {
    if (init.method === 'POST') {
      attempts++
      if (attempts === 1) throw new TypeError('Connection lost after submit')
      return Response.json({ revisionId: 'revision', jobId: 'job' })
    }
    return Response.json(initial)
  })
  vi.stubGlobal('fetch', fetcher)
  const { result } = renderHook(() => useHyperframeProject(initial))
  await act(async () => { await result.current.generate() })
  expect(result.current.error?.code).toBe('NETWORK_ERROR')
  await act(async () => { await result.current.generate() })
  const submissions = fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')
  expect(submissions).toHaveLength(2)
  expect(submissions[0]![1]!.body).toBe(submissions[1]![1]!.body)
  expect(result.current.error).toBeNull()
})
