// @vitest-environment jsdom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { useEditorAutosave } from '@/components/editor/useEditorAutosave'
import { makeEditorSpec } from './editorFixtures'

afterEach(() => {
  cleanup()
  window.localStorage.clear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test('waits for idle time before saving an edit', async () => {
  vi.useFakeTimers()
  const fetchMock = vi.fn(async () => Response.json({ editVersion: 1 }))
  vi.stubGlobal('fetch', fetchMock)
  const specA = makeEditorSpec()
  const specB = { ...specA, crop: { ...specA.crop, focusX: 0.25 } }

  const { rerender, result } = renderHook(
    ({ spec }) =>
      useEditorAutosave({ clipId: 'clip-1', spec, initialRevision: { editSpec: specA, editVersion: 0 }, delayMs: 1000 }),
    { initialProps: { spec: specA } },
  )
  rerender({ spec: specB })

  expect(result.current.status).toBe('unsaved')
  await act(async () => {
    await vi.advanceTimersByTimeAsync(999)
  })
  expect(fetchMock).not.toHaveBeenCalled()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1)
  })
  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(result.current.status).toBe('saved')
})

test('serializes requests and flushes the newest snapshot', async () => {
  vi.useFakeTimers()
  let resolveFirst!: (response: Response) => void
  const first = new Promise<Response>((resolve) => {
    resolveFirst = resolve
  })
  const fetchMock = vi.fn()
    .mockReturnValueOnce(first)
    .mockResolvedValueOnce(Response.json({ editVersion: 2 }))
  vi.stubGlobal('fetch', fetchMock)
  const specA = makeEditorSpec()
  const specB = { ...specA, crop: { ...specA.crop, focusX: 0.25 } }
  const specC = { ...specA, crop: { ...specA.crop, focusX: 0.75 } }

  const { rerender, result } = renderHook(
    ({ spec }) =>
      useEditorAutosave({ clipId: 'clip-1', spec, initialRevision: { editSpec: specA, editVersion: 0 }, delayMs: 1000 }),
    { initialProps: { spec: specA } },
  )
  rerender({ spec: specB })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000)
  })
  rerender({ spec: specC })
  resolveFirst(Response.json({ editVersion: 1 }))

  await act(async () => {
    await result.current.flush()
  })

  expect(fetchMock).toHaveBeenCalledTimes(2)
  const secondBody = JSON.parse(fetchMock.mock.calls[1]![1]!.body as string)
  expect(secondBody.editSpec.crop.focusX).toBe(0.75)
  expect(secondBody.expectedVersion).toBe(1)
  expect(result.current.status).toBe('saved')
})

test('keeps the latest edit retryable after a save failure', async () => {
  vi.useFakeTimers()
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(new Response('{}', { status: 500 }))
    .mockResolvedValueOnce(Response.json({ editVersion: 1 }))
  vi.stubGlobal('fetch', fetchMock)
  const specA = makeEditorSpec()
  const specB = { ...specA, crop: { ...specA.crop, focusX: 0.4 } }

  const { rerender, result } = renderHook(
    ({ spec }) =>
      useEditorAutosave({ clipId: 'clip-1', spec, initialRevision: { editSpec: specA, editVersion: 0 }, delayMs: 1000 }),
    { initialProps: { spec: specA } },
  )
  rerender({ spec: specB })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000)
  })

  expect(result.current.status).toBe('error')
  await act(async () => {
    await result.current.retry()
  })
  expect(fetchMock).toHaveBeenCalledTimes(2)
  expect(result.current.status).toBe('saved')
})

test('persists the offline draft across reload and checks the version shown in review', async () => {
  const fetchMock = vi.fn()
    .mockRejectedValueOnce(new TypeError('offline'))
    .mockResolvedValueOnce(Response.json({}, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ editVersion: 4 }))
  vi.stubGlobal('fetch', fetchMock)
  const saved = makeEditorSpec()
  const draft = { ...saved, crop: { ...saved.crop, focusX: 0.25 } }
  const fromOtherTab = { ...saved, crop: { ...saved.crop, focusX: 0.75 } }
  const open = (ownerId: string, editVersion: number, editSpec = saved, clipId = 'clip-1') => renderHook(
    ({ spec }) => useEditorAutosave({ ownerId, clipId, spec, initialRevision: { editSpec, editVersion } }),
    { initialProps: { spec: editSpec } },
  )

  const tab = open('owner-1', 1)
  tab.rerender({ spec: draft })
  await act(async () => { await expect(tab.result.current.flush()).rejects.toThrow() })
  tab.unmount()
  const otherOwner = open('owner-2', 2)
  const otherClip = open('owner-1', 2, saved, 'clip-2')
  expect(otherOwner.result.current.recovery).toBeNull()
  expect(otherClip.result.current.recovery).toBeNull()
  const reopened = open('owner-1', 2, fromOtherTab)
  expect(reopened.result.current.recovery).toBe('conflict')
  expect(reopened.result.current.draftSpec).toEqual(draft)
  expect(fetchMock).toHaveBeenCalledTimes(1)

  act(() => reopened.result.current.reviewDraft({ editSpec: fromOtherTab, editVersion: 2 }))
  reopened.rerender({ spec: reopened.result.current.draftSpec! })
  await act(async () => { await expect(reopened.result.current.applyDraft()).rejects.toThrow() })
  expect(reopened.result.current.recovery).toBe('conflict')
  expect(reopened.result.current.draftSpec).toEqual(draft)

  act(() => reopened.result.current.reviewDraft({ editSpec: fromOtherTab, editVersion: 3 }))
  await act(async () => { await expect(reopened.result.current.applyDraft()).resolves.toBe(4) })
  expect(reopened.result.current.status).toBe('saved')
  expect(fetchMock.mock.calls.map(call => JSON.parse(String(call[1].body)).expectedVersion)).toEqual([1, 2, 3])
  expect(window.localStorage.length).toBe(0)
})

test('retries the same in-flight snapshot before sending newer changes after a lost response', async () => {
  const fetchMock = vi.fn()
    .mockRejectedValueOnce(new TypeError('lost response'))
    .mockResolvedValueOnce(Response.json({ editVersion: 1 }))
    .mockResolvedValueOnce(Response.json({ editVersion: 2 }))
  vi.stubGlobal('fetch', fetchMock)
  const first = makeEditorSpec()
  const attempt = { ...first, crop: { ...first.crop, focusX: 0.25 } }
  const newest = { ...first, crop: { ...first.crop, focusX: 0.75 } }
  const { rerender, result } = renderHook(
    ({ spec }) => useEditorAutosave({ clipId: 'clip-1', ownerId: 'owner-1', spec, initialRevision: { editSpec: first, editVersion: 0 } }),
    { initialProps: { spec: first } },
  )
  rerender({ spec: attempt })
  await act(async () => { await expect(result.current.flush()).rejects.toThrow() })
  rerender({ spec: newest })
  await act(async () => { await expect(result.current.flush()).resolves.toBe(2) })
  const sent = fetchMock.mock.calls.map(call => JSON.parse(String(call[1].body)))
  expect(sent.map(body => body.expectedVersion)).toEqual([0, 0, 1])
  expect(sent.map(body => body.editSpec.crop.focusX)).toEqual([0.25, 0.25, 0.75])
})

test('saving one tab does not clear a concurrent tab’s recoverable edit', async () => {
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(Response.json({ editVersion: 1 }))
    .mockResolvedValueOnce(Response.json({}, { status: 409 })))
  const saved = makeEditorSpec()
  const firstEdit = { ...saved, crop: { ...saved.crop, focusX: 0.25 } }
  const secondEdit = { ...saved, crop: { ...saved.crop, focusX: 0.75 } }
  const open = (editSpec = saved, editVersion = 0) => renderHook(
    ({ spec }) => useEditorAutosave({ clipId: 'clip-1', ownerId: 'owner-1', spec, initialRevision: { editSpec, editVersion } }),
    { initialProps: { spec: editSpec } },
  )
  const first = open()
  const second = open()
  first.rerender({ spec: firstEdit })
  second.rerender({ spec: secondEdit })
  await act(async () => { await expect(first.result.current.flush()).resolves.toBe(1) })
  await act(async () => { await expect(second.result.current.flush()).rejects.toThrow() })
  const queuedEdit = { ...secondEdit, crop: { ...secondEdit.crop, focusX: 0.8 } }
  second.rerender({ spec: queuedEdit })
  expect(second.result.current.draftSpec).toEqual(queuedEdit)
  expect(window.localStorage.length).toBe(1)
  second.unmount()
  const reopened = open(firstEdit, 1)
  expect(reopened.result.current.recovery).toBe('conflict')
  expect(reopened.result.current.draftSpec).toEqual(queuedEdit)
})
