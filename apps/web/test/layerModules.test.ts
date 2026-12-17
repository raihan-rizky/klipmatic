import { expect, test } from 'vitest'
import { createComposition, parseComposition } from '../../../packages/hyperframes/src/layers'
import { insertLayerModule, LAYER_MODULES } from '../../../packages/hyperframes/src/layer-modules'

test('all starters materialize as editable native layers at the playhead', () => {
  for (const [width, height] of [[1080, 1920], [1920, 1080]]) {
    const empty = createComposition({ width: width!, height: height!, duration: 10, fps: 30 })
    for (const starter of LAYER_MODULES) {
      const one = insertLayerModule(empty, starter.id, 'one', 30, 'grouped')
      const two = insertLayerModule(one, starter.id, 'two', 75, 'separate')
      expect(parseComposition(two)).toEqual(two)
      expect(two.layers).toHaveLength(one.layers.length * 2)
      expect(two.layers.some(layer => layer.start === 75)).toBe(true)
      expect(new Set(two.layers.map(layer => layer.id)).size).toBe(two.layers.length)
    }
  }
})

test('starter background stays behind a selected text layer and effects target native member IDs', () => {
  const empty = createComposition({ width: 1080, height: 1920, duration: 10, fps: 30 })
  const withTitle = insertLayerModule(empty, 'kinetic-title', 'hook', 30, 'grouped')
  const composition = insertLayerModule(withTitle, 'background', 'base', 30, 'separate')
  expect(composition.layers[0]).toMatchObject({ id: 'base-background', kind: 'background' })
  expect(composition.layers.find(layer => layer.kind === 'effect')).toMatchObject({ targetId: 'hook-title' })
})
