import { expect, test } from 'vitest'
import { normalizeEditSpec } from '../src/types'
import { createDefaultEditSpecV3 } from '../src/timeline/defaults'
import { normalizeEditSpecV3 } from '../src/timeline/normalize'
import { DEFAULT_EDIT_SPEC } from '../src/types'

const context = { sourceId: 'revision', candidateDuration: 15, candidateAssetId: 'asset', assets: { asset: { id: 'asset', mediaType: 'video' as const, duration: 15, width: 1920, height: 1080, hasAudio: false } } }

test.each([[1080,1920], [1920,1080], [1080,1080]])('keeps %i by %i output across timeline save normalization', (width, height) => {
  const legacy = normalizeEditSpec({ output: { width, height, frameRate: 30 }, captions: { enabled: false } })
  const initial = createDefaultEditSpecV3(context, legacy)
  const saved = normalizeEditSpecV3(JSON.parse(JSON.stringify(initial)), context)
  expect(saved.output).toEqual({ width, height, frameRate: 30 })
  expect(saved.timeline.tracks.filter(track => track.type !== 'video').flatMap(track => track.clips)).toEqual([])
})

test('unsupported dimensions retain the legacy portrait fallback', () => {
  expect(normalizeEditSpec({ output: { width: 4, height: 40000 } }).output).toEqual(DEFAULT_EDIT_SPEC.output)
  expect(normalizeEditSpec({}).output).toEqual(DEFAULT_EDIT_SPEC.output)
})
