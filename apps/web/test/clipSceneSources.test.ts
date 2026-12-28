import { expect, test } from 'vitest'
import { validatePlacementSources, placementInterval } from '../lib/clipSceneSources'
import { createComposition, makeLayer } from '../../../packages/hyperframes/src/layers'
import { DEFAULT_OUTPUT } from '../../../packages/hyperframes/src/contracts'
import { CLIP_LAYER_SOURCE } from '../lib/clipTimelineLayers'
const document = { ...createComposition(DEFAULT_OUTPUT), layers: [makeLayer('text', 'title', 0, 100)] }
test('placement inputs and output must belong to its destination pin', () => {
  const pin = { id: 'pin', document, images: {} }
  expect(() => validatePlacementSources({ 'scene:a': { sourceId: 'pin', document } }, [pin])).not.toThrow()
  expect(() => validatePlacementSources({ 'scene:a': { sourceId: 'other', document } }, [pin])).toThrow()
  const image = { ...makeLayer('image', 'picture', 0, 100), assetId: '00000000-0000-4000-8000-000000000001' }
  expect(() =>
    validatePlacementSources({ 'scene:a': { sourceId: 'pin', document: { ...document, layers: [image] } } }, [
      pin,
    ]),
  ).toThrow()
  expect(() => placementInterval(document, 'missing')).toThrow()
  expect(placementInterval(document, null)).toEqual({ inFrame: 0, outFrame: 450 })
})

test('clip-authored layers are self-contained and cannot claim retained images', () => {
  const placement = { sourceId: CLIP_LAYER_SOURCE, document }
  expect(() => validatePlacementSources({ 'scene:title': placement }, [])).not.toThrow()

  const image = { ...makeLayer('image', 'picture', 0, 100), assetId: '00000000-0000-4000-8000-000000000001' }
  expect(() => validatePlacementSources({ 'scene:image': {
    ...placement, document: { ...document, layers: [image] },
  } }, [])).toThrow()
})
