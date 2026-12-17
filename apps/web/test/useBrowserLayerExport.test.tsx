// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { createComposition, makeLayer } from '../../../packages/hyperframes/src/layers'
import { useBrowserLayerExport } from '../components/hyperframes/useBrowserLayerExport'

const api = vi.hoisted(() => ({
  read: vi.fn(), command: vi.fn(), encode: vi.fn(), save: vi.fn(), digest: vi.fn(),
  list: vi.fn(), put: vi.fn(), remove: vi.fn(),
}))
vi.mock('../lib/hyperframes/editorRecoveryStore', () => ({
  listRecovery: api.list, putRecovery: api.put, deleteRecovery: api.remove,
}))
vi.mock('../lib/hyperframes/encodeLayers', () => ({ encodeLayerMp4: api.encode }))
vi.mock('../lib/browserMp4', () => ({ canEncodeBrowserMp4: async () => ({ supported: true }) }))
vi.mock('../lib/hyperframes/browserSave', () => ({ saveBrowserLayerMp4: api.save, mp4Digest: api.digest, downloadMp4: vi.fn() }))
vi.mock('../components/hyperframes/layerEditorClient', () => ({ layerRequest: api.read, layerCommand: api.command }))
afterEach(() => { cleanup(); vi.resetAllMocks() })

const output = { width: 1080, height: 1920, fps: 30, duration: 10 } as const
const document = { ...createComposition(output), layers: [makeLayer('text', 'title', 0, 300)] }
const claim = { state: 'claimed', exportId: 'export', revisionId: 'revision', leaseId: 'lease', document, images: {} }
const file = new Blob(['already encoded video'], { type: 'video/mp4' })
const sha256 = 'a'.repeat(64)

test('a reload can save the exact verified export without invoking the encoder again', async () => {
  let entry: unknown
  api.list.mockImplementation(async () => entry ? [entry] : [])
  api.command.mockResolvedValue(claim)
  api.read.mockResolvedValue({ state: 'retryable', exportId: claim.exportId, revisionId: claim.revisionId })
  api.encode.mockResolvedValue(file)
  api.digest.mockResolvedValue(sha256)
  api.put.mockImplementation(async (_store, saved) => { entry = saved })
  api.remove.mockResolvedValue(undefined)
  api.save.mockRejectedValueOnce(new Error('Connection dropped')).mockResolvedValueOnce({ exportId: claim.exportId })

  const original = renderHook(() => useBrowserLayerExport('project', 'revision', 'owner'))
  await act(() => original.result.current.render(document))
  expect(original.result.current.state).toMatchObject({ phase: 'failed', failedAt: 'saving' })
  expect(entry).toMatchObject({ id: 'export', ownerId: 'owner', revisionId: 'revision', file, sha256 })
  original.unmount()

  const restored = renderHook(() => useBrowserLayerExport('project', 'revision', 'owner'))
  await waitFor(() => expect(restored.result.current.recoveryFiles).toHaveLength(1))
  await act(() => restored.result.current.retrySave('export'))
  expect(api.encode).toHaveBeenCalledTimes(1)
  expect(api.save).toHaveBeenCalledTimes(2)
  expect(api.save.mock.calls[1]?.[3]).toBe(file)
  expect(api.remove).toHaveBeenCalledWith('exports', { ownerId: 'owner', projectId: 'project', revisionId: 'revision' }, 'export')
  expect(restored.result.current.state).toMatchObject({ phase: 'saved', exportId: 'export' })
})

test('browser recovery skips stored files associated with a different owner or revision', async () => {
  api.list.mockResolvedValue([
    { id: 'one', ownerId: 'different', projectId: 'project', revisionId: 'revision', file, bytes: file.size, sha256, updatedAt: 1 },
    { id: 'two', ownerId: 'owner', projectId: 'project', revisionId: 'different', file, bytes: file.size, sha256, updatedAt: 2 },
  ])
  const restored = renderHook(() => useBrowserLayerExport('project', 'revision', 'owner'))
  await waitFor(() => expect(api.list).toHaveBeenCalled())
  expect(restored.result.current.recoveryFiles).toEqual([])
  expect(api.read).not.toHaveBeenCalled()
})

test('a recovered MP4 waits for an existing lease and never starts rendering', async () => {
  api.list.mockResolvedValue([{ id: 'export', ownerId: 'owner', projectId: 'project', revisionId: 'revision',
    file, bytes: file.size, sha256, updatedAt: 1 }])
  api.read.mockResolvedValue({ state: 'active', exportId: 'export', revisionId: 'revision' })
  const restored = renderHook(() => useBrowserLayerExport('project', 'revision', 'owner'))
  await waitFor(() => expect(restored.result.current.recoveryFiles).toHaveLength(1))
  await act(() => restored.result.current.retrySave('export'))
  expect(restored.result.current.state).toMatchObject({ phase: 'active-elsewhere', exportId: 'export' })
  expect(api.command).not.toHaveBeenCalled()
  expect(api.save).not.toHaveBeenCalled()
  expect(api.encode).not.toHaveBeenCalled()
})

test('a storage quota failure leaves the current MP4 available for download and retry', async () => {
  api.list.mockResolvedValue([])
  api.put.mockRejectedValue(new DOMException('Storage full', 'QuotaExceededError'))
  api.remove.mockResolvedValue(undefined)
  api.command.mockResolvedValue(claim)
  api.read.mockResolvedValue({ state: 'active', exportId: 'export', revisionId: 'revision' })
  api.digest.mockResolvedValue(sha256)
  api.encode.mockResolvedValue(file)
  api.save.mockRejectedValueOnce(new Error('Upload interrupted')).mockResolvedValueOnce({ exportId: 'export' })
  const browser = renderHook(() => useBrowserLayerExport('project', 'revision', 'owner'))
  await act(() => browser.result.current.render(document))
  expect(browser.result.current.storageUnavailable).toBe(true)
  expect(browser.result.current.downloadable).toBe(true)
  await act(() => browser.result.current.retrySave())
  expect(api.encode).toHaveBeenCalledTimes(1)
  expect(api.save.mock.calls[1]?.[3]).toBe(file)
  expect(browser.result.current.state.phase).toBe('saved')
})
