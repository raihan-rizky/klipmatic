// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { useHyperframeProject } from '../components/hyperframes/useHyperframeProject'
import { DEFAULT_DRAFT, type HyperframeProjectDto } from '../lib/hyperframes/types'

const draft = { ...DEFAULT_DRAFT, prompt: 'A quiet morning.' }
const initial: HyperframeProjectDto = { id: 'project', title: 'Morning', draft, draftVersion: 1, activeRevisionId: null, selectedRevisionId: null, revisions: [] }
afterEach(() => { cleanup(); vi.unstubAllGlobals(); sessionStorage.clear() })

test('saves a new prompt as an editable project before generating a video', async () => {
  const blank = { ...initial, draft: DEFAULT_DRAFT, draftVersion: 0 }
  const fetcher = vi.fn(async (url: string, init: RequestInit = {}) => {
    if (url === '/api/hyperframes/projects' && init.method === 'POST') return Response.json({ projectId: initial.id })
    if (init.method === 'PATCH') return Response.json(initial)
    return Response.json(blank)
  })
  vi.stubGlobal('fetch', fetcher)
  const { result } = renderHook(() => useHyperframeProject(undefined, undefined, {
    ownerId: 'owner', onProjectCreated: vi.fn(),
  }))
  act(() => result.current.edit({ prompt: draft.prompt }))
  await act(async () => { await result.current.saveDraft() })

  expect(result.current.project?.id).toBe(initial.id)
  expect(result.current.saved).toBe(true)
  const save = fetcher.mock.calls.find(([, init]) => init?.method === 'PATCH')!
  expect(JSON.parse(String(save[1]?.body))).toMatchObject({ draft: { prompt: draft.prompt }, expectedVersion: 0 })
  expect(fetcher.mock.calls.some(([url, init]) => url.endsWith('/revisions') && init?.method === 'POST')).toBe(false)
})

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

test('acknowledges an accepted request on reload before the next deliberate submission', async () => {
  const storageKey = 'hyperframes:owner:project:pending'
  const requestKey = crypto.randomUUID()
  sessionStorage.setItem(storageKey, JSON.stringify({ signature: JSON.stringify(draft), url: '/api/hyperframes/projects/project/revisions', body: { draft, expectedVersion: 1, requestKey } }))
  const receipt = { revisionId: 'original', jobId: 'original-job' }
  const acknowledged = vi.fn()
  const fetcher = vi.fn(async (url: string, init: RequestInit = {}) => {
    if (url.endsWith('/requests/' + requestKey)) return Response.json({ receipt })
    if (init.method === 'POST') return Response.json({ revisionId: 'follow-up', jobId: 'next-job' })
    return Response.json({ ...initial, draftVersion: 2, selectedRevisionId: 'original' })
  })
  vi.stubGlobal('fetch', fetcher)
  const { result } = renderHook(() => useHyperframeProject(initial, initial.id, { ownerId: 'owner', onRevisionSubmitted: acknowledged }))
  act(() => result.current.edit({ prompt: 'The next film' }))
  await waitFor(() => expect(acknowledged).toHaveBeenCalledWith('project', 'original'))
  expect(sessionStorage.getItem(storageKey)).toBeNull()
  expect(fetcher.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
  expect(result.current.draft.prompt).toBe('The next film')
  await act(async () => { await result.current.generate() })
  const posts = fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')
  expect(posts).toHaveLength(1)
  const body = JSON.parse(String(posts[0]![1]!.body))
  expect(body.draft.prompt).toBe('The next film')
  expect(body.requestKey).not.toBe(requestKey)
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

test('a stale poll cannot roll a ready project back to pending', async () => {
  let resolveFirst!: (value: Response) => void
  const ready = { ...initial, title: 'Latest response' }
  const fetcher = vi.fn().mockImplementationOnce(() => new Promise<Response>(resolve => { resolveFirst = resolve })).mockResolvedValueOnce(Response.json(ready))
  vi.stubGlobal('fetch', fetcher)
  const { result } = renderHook(() => useHyperframeProject(initial))
  await act(async () => { await result.current.refresh() })
  await act(async () => { resolveFirst(Response.json(initial)) })
  expect(result.current.project?.title).toBe('Latest response')
})

test('a definitive input rejection lets an edited draft use a fresh request key', async () => {
  const keys: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    if (init.method !== 'POST') return Response.json(initial)
    keys.push(JSON.parse(String(init.body)).requestKey)
    return keys.length === 1
      ? Response.json({ error: { code: 'INPUT_NOT_READY', message: 'Pilih gambar lain.' } }, { status: 400 })
      : Response.json({ revisionId: 'new', jobId: 'job' })
  }))
  const { result } = renderHook(() => useHyperframeProject(initial, initial.id, { ownerId: 'owner' }))
  await act(async () => { await result.current.generate() })
  expect(result.current.error?.code).toBe('INPUT_NOT_READY')
  act(() => result.current.edit({ prompt: 'Corrected input' }))
  await act(async () => { await result.current.generate() })
  expect(new Set(keys).size).toBe(2)
})
