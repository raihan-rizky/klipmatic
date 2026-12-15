import { expect, test, vi } from 'vitest'
import { createComposition } from '../../../packages/hyperframes/src/layers'
import { createLayerEncoder } from '../lib/hyperframes/layerEncodeRuntime'
import { BROWSER_LAYER_MAX_BYTES } from '../lib/hyperframes/browserExportTypes'
import { encodeLayerMp4 } from '../lib/hyperframes/encodeLayers'

function fixture() {
  const addFrame = vi.fn(async (_time: number, _duration: number) => {})
  const cancel = vi.fn(async () => {})
  const finish = vi.fn(async () => new Blob(['encoded'], { type: 'video/mp4' }))
  const draw = vi.fn()
  const dispose = vi.fn()
  return { addFrame, cancel, finish, draw, dispose, prepareFrame: vi.fn(async () => {}) }
}

const document = createComposition({ width: 1080, height: 1920, fps: 30, duration: 30 })

test('streams exactly 900 frames at the project cadence', async () => {
  const session = fixture()
  const progress = vi.fn()
  const encode = createLayerEncoder(async () => session)
  expect((await encode({ document, images: {}, signal: new AbortController().signal, onProgress: progress })).type).toBe('video/mp4')
  expect(session.addFrame).toHaveBeenCalledTimes(900)
  expect(session.addFrame).toHaveBeenLastCalledWith(899 / 30, 1 / 30)
  expect(progress).toHaveBeenLastCalledWith(900, 900)
  expect(session.dispose).toHaveBeenCalledOnce()
  expect(BROWSER_LAYER_MAX_BYTES).toBe(105 * 1024 * 1024)
})

test('closes the encoder and assets when an expected image cannot be prepared', async () => {
  const session = fixture()
  session.prepareFrame.mockRejectedValue(new Error('Missing image'))
  const encode = createLayerEncoder(async () => session)
  await expect(encode({ document, images: {}, signal: new AbortController().signal })).rejects.toThrow('Missing image')
  expect(session.finish).not.toHaveBeenCalled()
  expect(session.cancel).toHaveBeenCalledOnce()
  expect(session.dispose).toHaveBeenCalledOnce()
})

test('cancels pending encoder backpressure without drawing a second frame', async () => {
  const session = fixture()
  const abort = new AbortController()
  session.addFrame.mockImplementation(() => {
    abort.abort()
    return new Promise(() => {})
  })
  const encode = createLayerEncoder(async () => session)
  await expect(encode({ document, images: {}, signal: abort.signal })).rejects.toMatchObject({ name: 'AbortError' })
  expect(session.draw).toHaveBeenCalledOnce()
  expect(session.cancel).toHaveBeenCalledOnce()
})

test('a worker frame failure requires a manual retry', async () => {
  const mainThread = vi.fn(() => { throw new Error('Main thread encoded the video again') })
  const terminate = vi.fn()
  class WorkerFixture {
    onmessage?: (event: { data: object }) => void
    terminate = terminate
    postMessage() {
      this.onmessage?.({ data: { state: 'started' } })
      this.onmessage?.({ data: { state: 'progress', frame: 430, total: 900 } })
      this.onmessage?.({ data: { state: 'failed', error: 'Image could not be decoded' } })
    }
  }
  vi.stubGlobal('Worker', WorkerFixture)
  vi.stubGlobal('OffscreenCanvas', class {})
  vi.stubGlobal('FontFace', class {})
  vi.stubGlobal('document', { createElement: mainThread })
  try {
    await expect(encodeLayerMp4({ document, images: {}, signal: new AbortController().signal })).rejects.toThrow('Image could not be decoded')
    expect(mainThread).not.toHaveBeenCalled()
    expect(terminate).toHaveBeenCalledOnce()
  } finally { vi.unstubAllGlobals() }
})
