import { expect, test, vi } from 'vitest'
import { DEFAULT_OUTPUT } from '../../../packages/hyperframes/src/contracts'
import { createComposition } from '../../../packages/hyperframes/src/layers'
import { openScenePlacement } from '../lib/scenePlacementMedia'
const f = vi.hoisted(() => ({ draw: vi.fn(), prepareFrame: vi.fn(), dispose: vi.fn(), mix: vi.fn() }))
vi.mock('../../../packages/hyperframes/src/layer-canvas', () => ({
  createLayerCanvasRenderer: () => ({ draw: f.draw, dispose: f.dispose }),
}))
vi.mock('../../../packages/hyperframes/src/layer-canvas-media', () => ({
  prepareLayerCanvasMedia: async () => ({ prepareFrame: f.prepareFrame, dispose: f.dispose }),
}))
vi.mock('../lib/hyperframes/layerAudio', () => ({ mixLayerAudio: f.mix }))
test('uses the trimmed source frame and reads a single mix through the linked audio schedule', async () => {
  const document = createComposition(DEFAULT_OUTPUT)
  const buffer = { duration: 15 }
  f.mix.mockResolvedValue(buffer)
  const source = await openScenePlacement(
    { document, images: {}, sourceId: 'retained' },
    new AbortController().signal,
    () => ({ getContext: () => ({}) }) as unknown as HTMLCanvasElement,
  )
  await source.frameAt(1 + 4.5 - 4)
  expect(f.draw).toHaveBeenCalledWith(45)
  expect(f.mix).not.toHaveBeenCalled()
  const audio = []
  for await (const part of source.readAudio(1, 2)) audio.push(part)
  expect(audio).toEqual([{ timestamp: 0, duration: 15, buffer }])
  source.close()
})
