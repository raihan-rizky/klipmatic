// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, expect, test, vi } from 'vitest'
import { createComposition, makeLayer, makeSoundLayer } from '../../../packages/hyperframes/src/layers'
import { DEFAULT_OUTPUT } from '../../../packages/hyperframes/src/contracts'
import { useBrowserLayerExport } from '../components/hyperframes/useBrowserLayerExport'

const mocks = vi.hoisted(() => ({
  command: vi.fn(), request: vi.fn(), encode: vi.fn(), support: vi.fn(), save: vi.fn(),
  listRecovery: vi.fn(), putRecovery: vi.fn(), deleteRecovery: vi.fn(),
}))
vi.mock('../lib/hyperframes/editorRecoveryStore', () => ({
  listRecovery: mocks.listRecovery, putRecovery: mocks.putRecovery, deleteRecovery: mocks.deleteRecovery,
}))
vi.mock('../components/hyperframes/layerEditorClient', () => ({ layerCommand: mocks.command, layerRequest: mocks.request }))
vi.mock('../lib/browserMp4', () => ({ canEncodeBrowserMp4: mocks.support }))
vi.mock('../lib/hyperframes/encodeLayers', () => ({ encodeLayerMp4: mocks.encode }))
vi.mock('../lib/hyperframes/browserSave', () => ({ saveBrowserLayerMp4: mocks.save, downloadMp4: vi.fn(),
  mp4Digest: async () => 'a'.repeat(64) }))

beforeEach(() => vi.resetAllMocks())

test('explicit export freezes the unsaved edit and retries saving the same file', async () => {
  const title = { ...makeLayer('text', 'title', 0, 120), text: 'Unsaved' }
  const sound = makeSoundLayer('sound', 'builtin:sfx:click', 30, 300, 30)
  const document = { ...createComposition(DEFAULT_OUTPUT), layers: [title, sound] }
  const file = new Blob(['video'], { type: 'video/mp4' })
  mocks.support.mockResolvedValue({ supported: true })
  mocks.request.mockResolvedValue({ state: 'active', exportId: 'export' })
  mocks.command.mockImplementation(async (_path, payload) => ({
    state: 'claimed', exportId: 'export', leaseId: 'lease', revisionId: 'revision', document: payload.document, images: {},
  }))
  mocks.encode.mockResolvedValue(file)
  mocks.save.mockRejectedValueOnce(new Error('Upload interrupted')).mockResolvedValue({ exportId: 'export' })
  const { result, unmount } = renderHook(() => useBrowserLayerExport('project', 'revision'))
  expect(mocks.encode).not.toHaveBeenCalled()
  await act(async () => {
    const running = result.current.render(document)
    title.text = 'Later edit'
    sound.hidden = true
    await running
  })
  expect(mocks.encode.mock.calls[0]?.[0].document.layers[0].text).toBe('Unsaved')
  expect(mocks.encode.mock.calls[0]?.[0].document.layers[1]).toMatchObject({ hidden: false, start: 30 })
  expect(mocks.support).toHaveBeenCalledWith(expect.objectContaining({ withAudio: true }))
  await waitFor(() => expect(result.current.state).toMatchObject({ phase: 'failed', failedAt: 'saving' }))
  await act(async () => { await result.current.retrySave() })
  expect(mocks.encode).toHaveBeenCalledOnce()
  expect(mocks.save.mock.calls[1]?.[3]).toBe(file)
  expect(result.current.state).toMatchObject({ phase: 'saved', exportId: 'export' })
  unmount()
})

test('resumes a previously stored MP4 and keeps its existing multipart upload', async () => {
  const file = new Blob(['encoded movie bytes'], { type: 'video/mp4' })
  const sha256 = 'a'.repeat(64)
  mocks.listRecovery.mockResolvedValue([{ id: 'export', ownerId: 'owner', projectId: 'project',
    revisionId: 'revision', updatedAt: Date.now(), file, bytes: file.size, sha256 }])
  mocks.request.mockResolvedValue({ state: 'retryable', exportId: 'export', revisionId: 'revision' })
  mocks.command.mockResolvedValue({ state: 'claimed', exportId: 'export', revisionId: 'revision', leaseId: 'renewed-lease' })
  mocks.putRecovery.mockResolvedValue(undefined)
  mocks.deleteRecovery.mockResolvedValue(undefined)
  mocks.save.mockResolvedValue({ exportId: 'export' })

  const { result } = renderHook(() => useBrowserLayerExport('project', 'revision', 'owner'))
  await waitFor(() => expect(result.current.recoveryFiles).toHaveLength(1))
  await act(async () => { await result.current.retrySave('export') })
  expect(mocks.command).toHaveBeenCalledWith('/api/hyperframes/projects/project/exports/export/browser/resume', { bytes: file.size, sha256 })
  expect(mocks.save).toHaveBeenCalledWith('project', 'export', 'renewed-lease', file, expect.any(AbortSignal), expect.any(Function), sha256)
  expect(mocks.encode).not.toHaveBeenCalled()
  expect(result.current.state).toMatchObject({ phase: 'saved', exportId: 'export' })
})

test('recognizes a saved file after the finalize response is lost', async () => {
  const document = { ...createComposition(DEFAULT_OUTPUT), layers: [makeLayer('text', 'title', 0, 120)] }
  const file = new Blob(['mp4'], { type: 'video/mp4' })
  mocks.support.mockResolvedValue({ supported: true })
  mocks.command.mockResolvedValue({ state: 'claimed', exportId: 'export', leaseId: 'lease', revisionId: 'revision', document, images: {} })
  mocks.encode.mockResolvedValue(file)
  mocks.save.mockRejectedValue(new Error('Connection closed'))
  mocks.request.mockResolvedValue({ state: 'ready', exportId: 'export', revisionId: 'revision' })
  const { result } = renderHook(() => useBrowserLayerExport('project', 'revision'))
  await act(async () => { await result.current.render(document) })
  expect(result.current.state).toMatchObject({ phase: 'saved', exportId: 'export' })
  expect(mocks.save).toHaveBeenCalledOnce()
  expect(mocks.request).toHaveBeenCalledWith('/api/hyperframes/projects/project/exports/export/browser')
})

test('keeps an unsupported device idle at the server', async () => {
  mocks.support.mockResolvedValue({ supported: false, reason: 'H.264 is unavailable.' })
  const { result } = renderHook(() => useBrowserLayerExport('project', 'revision'))
  await act(async () => { await result.current.render(createComposition(DEFAULT_OUTPUT)) })
  expect(mocks.command).not.toHaveBeenCalled()
  expect(mocks.encode).not.toHaveBeenCalled()
  expect(result.current.state).toMatchObject({ phase: 'failed', failedAt: 'preparing', reason: 'H.264 is unavailable.' })
})

test('an arriving layer stays outside the partial browser export started before it arrived', async () => {
  const title = { ...makeLayer('text', 'title', 22, 180), text: 'Frozen headline' }
  const document = { ...createComposition(DEFAULT_OUTPUT), layers: [title] }
  const file = new Blob(['partial'], { type: 'video/mp4' })
  let acceptClaim!: () => void
  mocks.support.mockResolvedValue({ supported: true })
  mocks.command.mockImplementation((_path, payload) => new Promise(resolve => {
    acceptClaim = () => resolve({ state: 'claimed', exportId: 'export', leaseId: 'lease',
      revisionId: 'revision', document: payload.document, images: {} })
  }))
  mocks.encode.mockResolvedValue(file)
  mocks.save.mockResolvedValue({ exportId: 'export' })
  const { result } = renderHook(() => useBrowserLayerExport('project', 'revision'))
  expect(mocks.command).not.toHaveBeenCalled()
  let rendering!: Promise<void>
  act(() => { rendering = result.current.render(document) })
  await waitFor(() => expect(mocks.command).toHaveBeenCalledOnce())
  document.layers.push({ ...title, id: 'late' })
  await act(async () => { acceptClaim(); await rendering })
  expect(mocks.encode.mock.calls[0]?.[0].document.layers).toEqual([title])
  expect(result.current.state).toMatchObject({ phase: 'saved' })
})
