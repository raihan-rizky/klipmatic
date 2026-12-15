import { expect, test, vi } from 'vitest'
import { createComposition } from '../../../packages/hyperframes/src/layers'
import { createLayerEncoder } from '../lib/hyperframes/layerEncodeRuntime'
import { BROWSER_LAYER_MAX_BYTES } from '../lib/hyperframes/browserExportTypes'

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
