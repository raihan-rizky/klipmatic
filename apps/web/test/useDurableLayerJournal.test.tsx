// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { createComposition, makeLayer, type Composition } from '../../../packages/hyperframes/src/layers'
import { DEFAULT_OUTPUT } from '../../../packages/hyperframes/src/contracts'
import type { DraftContent, LayerDraftRecord } from '../components/hyperframes/layerDraftRecovery'
import { applyLayerDelta } from '../components/hyperframes/layerEditorClient'
import { useLayerEditor } from '../components/hyperframes/useLayerEditor'

const journal = vi.hoisted(() => ({
  save: vi.fn<(content: DraftContent | null) => Promise<void>>(async () => {}),
  abandoned: vi.fn<() => Promise<LayerDraftRecord[]>>(async () => []),
  close: () => {},
}))
vi.mock('../components/hyperframes/layerDraftJournal', () => ({ LayerDraftJournal: class {
  save = journal.save
  abandoned = journal.abandoned
  adopt = async (_record: LayerDraftRecord, guard: () => boolean) => guard()
  close = journal.close
} }))
vi.mock('../lib/supabase/client', () => ({ supabaseBrowser: () => { throw new Error('No Realtime fixture') } }))
afterEach(() => { cleanup(); vi.unstubAllGlobals(); journal.save.mockClear(); journal.abandoned.mockClear() })

test('reloading after undo reconciles a delayed autosave without losing a newer remote edit', async () => {
  const title = { ...makeLayer('text', 'title', 0, 120), text: 'Before' }
  const base = { ...createComposition(DEFAULT_OUTPUT), layers: [title] }
  const submitted = { ...base, layers: [{ ...title, text: 'After' }] }
  let document: Composition = base
  let version = 0
  let patches = 0
  let finish!: (value: Response) => void
  const snapshot = () => Response.json({ version, sequence: version, state: 'ready', document, pending: [], images: {}, suggestions: [] })
  const fetcher = vi.fn(async (_path: string, options?: RequestInit) => {
    if (options?.method !== 'PATCH') return snapshot()
    const request = JSON.parse(options.body as string)
    if (++patches === 1) return new Promise<Response>(resolve => { finish = resolve })
    if (patches === 2) {
      expect(request).toEqual({ changes: [], expectedVersion: 0 })
      document = { ...base, layers: [{ ...title, text: 'After', hidden: true }] }
      version = 2
      finish(snapshot())
      return Response.json({ error: { code: 'LAYER_CONFLICT' } }, { status: 409 })
    }
    expect(request).toMatchObject({ expectedVersion: 2, changes: [{ id: title.id, fields: ['text'] }] })
    document = applyLayerDelta(document, request)
    version++
    return snapshot()
  })
  vi.stubGlobal('fetch', fetcher)
  const { result, unmount } = renderHook(() => useLayerEditor('project', 'revision', 'owner'))
  await waitFor(() => expect(result.current.document).toEqual(base))
  let saving!: Promise<void>
  act(() => {
    result.current.edit(submitted)
    saving = result.current.flush()
  })
  await waitFor(() => expect(finish).toBeDefined())
  act(() => result.current.undo())
  const persisted = journal.save.mock.calls.at(-1)?.[0]
  expect(persisted).toMatchObject({ delta: { changes: [] }, submitted: { version: 0, document: submitted } })
  unmount()
  journal.abandoned.mockResolvedValueOnce([{
    ...persisted!, id: 'draft', ownerId: 'owner', projectId: 'project', revisionId: 'revision',
    sequence: 1, updatedAt: 0,
  }])
  const reopened = renderHook(() => useLayerEditor('project', 'revision', 'owner'))
  await waitFor(() => {
    expect(version).toBe(3)
    expect(reopened.result.current.dirty).toBe(false)
    expect(reopened.result.current.document?.layers[0]).toMatchObject({ text: 'Before', hidden: true })
  })
  await saving
  expect(patches).toBe(3)
  expect(journal.save.mock.calls.at(-1)?.[0]).toBeNull()
})

test('later server changes stay outside the active draft review', async () => {
  const title = { ...makeLayer('text', 'title', 0, 120), text: 'Before' }
  const caption = makeLayer('text', 'caption', 0, 120)
  const base = { ...createComposition(DEFAULT_OUTPUT), layers: [title, caption] }
  const generated = makeLayer('shape', 'generated', 0, 120)
  let version = 0
  let document: Composition = base
  vi.stubGlobal('fetch', async () => Response.json({
    version, sequence: version, document, pending: [], images: {}, suggestions: [],
  }))
  const { result } = renderHook(() => useLayerEditor('project', 'revision', 'owner'))
  await waitFor(() => expect(result.current.document).toEqual(base))
  act(() => result.current.edit({ ...base, layers: [{ ...title, text: 'My title' }, caption] }))
  const savedTitle = { ...title, text: 'Other title' }
  version++
  document = { ...base, layers: [savedTitle, { ...caption, text: 'First caption' }, generated] }
  await act(async () => { await result.current.refresh() })
  version++
  const latestCaption = { ...caption, text: 'Latest caption' }
  document = { ...base, layers: [savedTitle, latestCaption, generated] }
  await act(async () => { await result.current.refresh() })
  expect(result.current.overlappingDraft?.delta).toEqual({
    changes: [{ id: title.id, value: { ...title, text: 'My title' }, fields: ['text'] }],
  })
  act(() => {
    expect(result.current.resolveOverlappingDraft(new Set(['title:text']), 1)).toBe(false)
    expect(result.current.resolveOverlappingDraft(new Set(['title:text']), 2)).toBe(true)
  })
  expect(result.current.document?.layers).toEqual([{ ...title, text: 'My title' }, latestCaption, generated])
})
