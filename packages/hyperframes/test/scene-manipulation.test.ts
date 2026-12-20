import { expect, test } from 'vitest'
import { DEFAULT_OUTPUT } from '../src/contracts'
import { createComposition, makeLayer } from '../src/layers'
import { canvasLayerGeometry } from '../src/layer-canvas-geometry'
import { transformCanvasItem } from '../src/canvas-transform'

const text = {
  ...makeLayer('text', 'title', 0, 100),
  x: 0.3,
  y: 0.3,
  width: 0.2,
  height: 0.2,
  size: 0.05,
  textFit: { minSize: 0.02, maxReadingUnits: 40 },
  groupId: 'grp',
}
const group = {
  id: 'grp',
  name: 'Titles',
  styleId: '',
  presentation: 'grouped' as const,
  x: 0,
  y: 0,
  scale: 2,
  opacity: 1,
  hidden: false,
  start: 0,
  end: 100,
}
const scene = { ...createComposition(DEFAULT_OUTPUT), layers: [text], groups: [group] }
test('drag maps output pixels through a scaled parent', () => {
  const moved = transformCanvasItem(scene, 'title', 5, 'move', { x: 72, y: 0 }, () => true)!
  expect(moved.x! - text.x).toBeCloseTo(1 / 30)
})
test('corner scaling enlarges fitted text about the opposite corner', () => {
  const box = canvasLayerGeometry(scene, 5, { hasImage: () => true })[0]!.bounds
  const change = transformCanvasItem(
    scene,
    'title',
    5,
    'nw',
    { x: -box.width / 2, y: -box.height / 2 },
    () => true,
  )!
  expect(change.width).toBeCloseTo(0.3)
  expect(change.size).toBeCloseTo(0.075)
  expect(change.textFit?.minSize).toBeCloseTo(0.03)
  expect(change.x! + change.width!).toBeCloseTo(text.x + text.width)
})
