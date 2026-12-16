// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { DEFAULT_OUTPUT } from '../../../packages/hyperframes/src/contracts'
import { createComposition, makeLayer, type Composition } from '../../../packages/hyperframes/src/layers'
import type { LayerSceneDto } from '../lib/hyperframes/layers'
import { useLayerEditor } from '../components/hyperframes/useLayerEditor'

vi.mock('@/lib/supabase/client', () => ({ supabaseBrowser: () => { throw new Error('Realtime unavailable') } }))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function layerScene(document: Composition, updates: Partial<LayerSceneDto> = {}): LayerSceneDto {
  return {
    revisionId: 'revision', version: 1, sequence: 1, state: 'generating',
    error: null, document, pending: [], suggestions: [], images: {}, ...updates,
  }
}

test('a trim and its undo preserve a concurrent generated update and newly ready layer', async () => {
  const headline = makeLayer('text', 'headline', 0, 150)
  const first = { ...createComposition(DEFAULT_OUTPUT), layers: [headline] }
  const revised = { ...headline, text: 'Generated headline' }
  const caption = makeLayer('text', 'caption', 0, 150)
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(Response.json(layerScene(first)))
    .mockResolvedValueOnce(Response.json(layerScene({ ...first, layers: [revised, caption] }, {
      sequence: 2, state: 'ready',
      suggestions: [{ id: 'prompt', before: headline, layer: revised, targetId: headline.id, applied: true }],
    }))))

  const { result } = renderHook(() => useLayerEditor('project', 'revision'))
  await waitFor(() => expect(result.current.document).toEqual(first))
  act(() => result.current.edit({ ...first, layers: [{ ...headline, end: 90 }] }))
  await act(async () => { await result.current.refresh() })
  expect(result.current.document?.layers).toEqual([{ ...revised, end: 90 }, caption])

  act(() => result.current.undo())
  expect(result.current.document?.layers).toEqual([revised, caption])
  act(() => result.current.redo())
  expect(result.current.document?.layers).toEqual([{ ...revised, end: 90 }, caption])
})

test('a worker progress refresh leaves the unsaved timeline and undo history in place', async () => {
  const headline = makeLayer('text', 'headline', 0, 150)
  const initial = { ...createComposition(DEFAULT_OUTPUT), layers: [headline] }
  const workerProgress: NonNullable<LayerSceneDto['workerProgress']> = {
    timedOut: false, runId: 'run',
    availability: { available: 0, state: 'busy', observedAt: '2026-12-15T00:00:01Z' },
  }
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json(layerScene(initial)))
    .mockResolvedValueOnce(Response.json(layerScene(initial, { workerProgress })))
  vi.stubGlobal('fetch', fetcher)
  const { result } = renderHook(() => useLayerEditor('project', 'revision'))
  await waitFor(() => expect(result.current.document).toEqual(initial))
  const trimmed = { ...initial, layers: [{ ...headline, end: 90 }] }
  act(() => result.current.edit(trimmed))

  await act(async () => { await result.current.refresh() })
  expect(fetcher.mock.calls[1]?.[0]).toContain('?after=1&worker=1')
  expect(result.current.remote?.workerProgress).toEqual(workerProgress)
  expect(result.current.document).toEqual(trimmed)
  act(() => result.current.undo())
  expect(result.current.document).toEqual(initial)
})

test('same-sequence progress recovers from a network loss without replacing locally edited text', async () => {
  const headline = makeLayer('text', 'headline', 0, 150)
  const initial = { ...createComposition(DEFAULT_OUTPUT), layers: [headline] }
  const generation = (count: number): NonNullable<LayerSceneDto['generation']> => ({
    observedAt: `2026-12-16T10:00:0${count}.000Z`, cursor: 'progress-' + count,
    scene: { runId: 'scene-run', attempt: 1, mode: 'scene', stage: 'generating_layers', queuedAt: '2026-12-16T09:59:00.000Z',
      stageAt: '2026-12-16T10:00:00.000Z', readyCount: count, slots: null, finishedAt: null, retryable: false, eta: null },
    byLayer: {},
  })
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json(layerScene(initial, { generation: generation(3) })))
    .mockRejectedValueOnce(new TypeError('Offline'))
    .mockResolvedValueOnce(Response.json(layerScene(initial, { generation: generation(4) })))
  vi.stubGlobal('fetch', fetcher)
  const { result } = renderHook(() => useLayerEditor('project', 'revision'))
  await waitFor(() => expect(result.current.remote?.generation?.scene?.readyCount).toBe(3))
  act(() => result.current.edit({ ...initial, layers: [{ ...headline, text: 'My edit' }] }))
  await act(async () => { await result.current.refresh() })
  expect(result.current.reconnecting).toBe(true)
  expect(result.current.remote?.generation?.scene?.readyCount).toBe(3)
  await act(async () => { await result.current.refresh() })
  expect(result.current.reconnecting).toBe(false)
  expect(result.current.remote?.generation?.scene?.readyCount).toBe(4)
  expect(result.current.document?.layers[0]).toMatchObject({ text: 'My edit' })
  expect(fetcher.mock.calls[2]?.[0]).toContain('progress=progress-3')
})

test('a read that resolves after the next revision opens cannot restore the first revision', async () => {
  const document = createComposition(DEFAULT_OUTPUT)
  let resolvePrevious!: (response: Response) => void
  const fetcher = vi.fn()
    .mockReturnValueOnce(new Promise<Response>(resolve => { resolvePrevious = resolve }))
    .mockResolvedValueOnce(Response.json(layerScene(document, { revisionId: 'next', sequence: 1 })))
  vi.stubGlobal('fetch', fetcher)
  const { result, rerender } = renderHook(({ revision }) => useLayerEditor('project', revision), { initialProps: { revision: 'old' } })
  rerender({ revision: 'next' })
  await waitFor(() => expect(result.current.remote?.revisionId).toBe('next'))
  await act(async () => { resolvePrevious(Response.json(layerScene(document, { revisionId: 'old', sequence: 9 }))) })
  expect(result.current.remote?.revisionId).toBe('next')
})

test('autosave works after a connection recovers from a failed initial load', async () => {
  const headline = makeLayer('text', 'headline', 0, 150)
  const initial = { ...createComposition(DEFAULT_OUTPUT), layers: [headline] }
  const changed = { ...initial, layers: [{ ...headline, text: 'Edited after reconnect' }] }
  const fetcher = vi.fn()
    .mockRejectedValueOnce(new TypeError('Offline'))
    .mockResolvedValueOnce(Response.json(layerScene(initial)))
    .mockResolvedValueOnce(Response.json(layerScene(changed, { version: 2, sequence: 2 })))
  vi.stubGlobal('fetch', fetcher)
  const { result } = renderHook(() => useLayerEditor('project', 'revision'))
  await waitFor(() => expect(result.current.error?.message).toBe('Layers could not be loaded.'))
  act(() => { window.dispatchEvent(new Event('online')) })
  await waitFor(() => expect(result.current.document).toEqual(initial))
  expect(result.current.error).toBeNull()

  act(() => result.current.edit(changed))
  await waitFor(() => expect(result.current.dirty).toBe(false))
  expect(fetcher.mock.calls[2]?.[1].method).toBe('PATCH')
})

test('reconnecting retries an autosave that never reached the server', async () => {
  const headline = makeLayer('text', 'headline', 0, 150)
  const first = { ...createComposition(DEFAULT_OUTPUT), layers: [headline] }
  const changed = { ...first, layers: [{ ...headline, hidden: true }] }
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json(layerScene(first)))
    .mockRejectedValueOnce(new TypeError('Disconnected'))
    .mockResolvedValueOnce(Response.json(null))
    .mockResolvedValueOnce(Response.json(layerScene(changed, { version: 2, sequence: 2 })))
  vi.stubGlobal('fetch', fetcher)
  const { result } = renderHook(() => useLayerEditor('project', 'revision'))
  await waitFor(() => expect(result.current.document).toEqual(first))
  act(() => result.current.edit(changed))
  await act(async () => { await expect(result.current.flush()).rejects.toThrow('Disconnected') })

  act(() => { window.dispatchEvent(new Event('online')) })
  await waitFor(() => expect(result.current.dirty).toBe(false))
  expect(result.current.document).toEqual(changed)
  expect(result.current.error).toBeNull()
  expect(fetcher.mock.calls.map(([, init]) => init.method)).toEqual(['GET', 'PATCH', 'GET', 'PATCH'])
})

test('a save that lost its response is recognized on retry and later edits still save', async () => {
  const headline = makeLayer('text', 'headline', 0, 150)
  const first = { ...createComposition(DEFAULT_OUTPUT), layers: [headline] }
  const trimmed = { ...first, layers: [{ ...headline, end: 90 }] }
  const updated = { ...first, layers: [{ ...headline, end: 90, text: 'Keep typing' }] }
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json(layerScene(first)))
    .mockRejectedValueOnce(new TypeError('Lost response'))
    .mockImplementationOnce(async (_, request) => request.method === 'GET'
      ? Response.json(layerScene(trimmed, { version: 2, sequence: 2 }))
      : Response.json({ error: { code: 'LAYER_CONFLICT', message: 'Version changed' } }, { status: 409 }))
    .mockResolvedValueOnce(Response.json(layerScene(updated, { version: 3, sequence: 3 })))
  vi.stubGlobal('fetch', fetcher)
  const { result } = renderHook(() => useLayerEditor('project', 'revision'))
  await waitFor(() => expect(result.current.document).toEqual(first))
  act(() => result.current.edit(trimmed))
  await act(async () => { await expect(result.current.flush()).rejects.toThrow('Lost response') })

  act(() => result.current.edit(updated))
  await act(async () => { await result.current.flush() })
  expect(result.current.document).toEqual(updated)
  expect(result.current.dirty).toBe(false)
  expect(result.current.error).toBeNull()
  const requests = fetcher.mock.calls.map(([, init]) => init)
  expect(requests.map(request => request.method)).toEqual(['GET', 'PATCH', 'GET', 'PATCH'])
  expect(JSON.parse(requests[3].body)).toMatchObject({
    expectedVersion: 2, changes: [{ id: headline.id, fields: ['text'] }],
  })
})

test('a retry does not overwrite a conflicting edit saved by another tab', async () => {
  const headline = makeLayer('text', 'headline', 0, 150)
  const first = { ...createComposition(DEFAULT_OUTPUT), layers: [headline] }
  const other = { ...headline, end: 60, text: 'From another tab' }
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json(layerScene(first)))
    .mockRejectedValueOnce(new TypeError('Disconnected'))
    .mockResolvedValueOnce(Response.json(layerScene({ ...first, layers: [other] }, { version: 2, sequence: 2 })))
  vi.stubGlobal('fetch', fetcher)
  const { result } = renderHook(() => useLayerEditor('project', 'revision'))
  await waitFor(() => expect(result.current.document).toEqual(first))
  act(() => result.current.edit({ ...first, layers: [{ ...headline, end: 90 }] }))
  await act(async () => { await expect(result.current.flush()).rejects.toThrow('Disconnected') })

  await act(async () => { await expect(result.current.flush()).rejects.toMatchObject({ code: 'LAYER_CONFLICT' }) })
  expect(result.current.document?.layers).toEqual([{ ...other, end: 90 }])
  expect(result.current.error?.code).toBe('LAYER_CONFLICT')
  expect(result.current.dirty).toBe(true)
  expect(fetcher.mock.calls.map(([, request]) => request.method)).toEqual(['GET', 'PATCH', 'GET'])
})
