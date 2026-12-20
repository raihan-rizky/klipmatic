// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { createComposition, makeLayer, type Composition } from '../../../packages/hyperframes/src/layers'
import { DEFAULT_OUTPUT } from '../../../packages/hyperframes/src/contracts'
import LayerCanvasSelection from '../components/hyperframes/LayerCanvasSelection'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const output = { ...DEFAULT_OUTPUT, width: 1920, height: 1080 }
const group = { id: 'preset', name: 'Preset', styleId: 'caption-news', presentation: 'grouped' as const,
  start: 0, end: 100, x: 0, y: 0, scale: 2, opacity: 1, hidden: false }
const background = { ...makeLayer('shape', 'visible-underneath', 0, 100), x: 0, y: 0, width: 1, height: 1 }
const headline = { ...makeLayer('shape', 'headline', 0, 100), groupId: group.id, x: .3, y: .3, width: .2, height: .2 }

function setup(scene: Composition, { selected = null, expanded = new Set<string>(), frame = 30 }: {
  selected?: string | null; expanded?: ReadonlySet<string>; frame?: number
} = {}) {
  const onSelect = vi.fn()
  const onPause = vi.fn()
  const onPosition = vi.fn()
  const props = { scene, images: {}, selected, expanded,
    frame, onSelect, onPause, onExpand: vi.fn(), onPreview: vi.fn(),
    onCommit: (edit: (current: Composition) => Composition) => {
      const after = edit(scene)
      const oldItems = [...scene.layers, ...scene.groups]
      const item = [...after.layers, ...after.groups].find(next => oldItems.some(old => old.id === next.id && (old.x !== next.x || old.y !== next.y)))
      if (item) onPosition({ id: item.id, x: item.x, y: item.y })
    } }
  const view = render(<LayerCanvasSelection {...props} />)
  const surface = view.container.firstElementChild as HTMLElement
  vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ width: 360, height: 200 }))
  const rerender = (nextScene: Composition, nextSelected = selected) => view.rerender(<LayerCanvasSelection {...props}
    scene={nextScene} selected={nextSelected} />)
  return { ...props, surface, onSelect, onPause, onPosition, rerender }
}

test('clicks the top drawable and maps a collapsed child to its group', () => {
  const scene = { ...createComposition(output), layers: [background, headline], groups: [group] }
  const { surface, onSelect } = setup(scene)
  fireEvent.pointerDown(surface, { clientX: 100, clientY: 40, pointerId: 1, button: 0 })
  fireEvent.pointerUp(surface, { clientX: 100, clientY: 40, pointerId: 1 })
  expect(onSelect).toHaveBeenCalledWith('preset')
})

test('an expanded group selects its child and a hidden top layer leaves the visible one selectable', () => {
  const hidden = { ...makeLayer('shape', 'hidden-top', 0, 100), hidden: true, x: 0, y: 0, width: 1, height: 1 }
  const scene = { ...createComposition(output), layers: [background, headline, hidden], groups: [group] }
  const { surface, onSelect } = setup(scene, { expanded: new Set(['preset']) })
  fireEvent.pointerDown(surface, { clientX: 100, clientY: 40, pointerId: 1, button: 0 })
  fireEvent.pointerUp(surface, { clientX: 100, clientY: 40, pointerId: 1 })
  expect(onSelect).toHaveBeenCalledWith('headline')
  onSelect.mockClear()
  fireEvent.pointerDown(surface, { clientX: 300, clientY: 100, pointerId: 2, button: 0 })
  fireEvent.pointerUp(surface, { clientX: 300, clientY: 100, pointerId: 2 })
  expect(onSelect).toHaveBeenCalledWith('visible-underneath')
})

test('a click on an empty cup selects the cup track in a separate motion scene', () => {
  const separate = { ...group, scene: true as const, presentation: 'separate' as const, scale: 1 }
  const cup = { ...makeLayer('motion', 'cup', 0, 100), groupId: separate.id,
    part: { type: 'actor', style: 'editorial-cutout', vessel: true, actor: { id: 'cup', model: 'mug',
      keys: [[0, .8, 0, 90, 'empty'], [100, .8, 0, 90, 'empty']] } } } satisfies Composition['layers'][number]
  const water = { ...makeLayer('motion', 'water', 0, 100), groupId: separate.id,
    part: { type: 'fill', style: 'editorial-cutout', sourceId: cup.id } } satisfies Composition['layers'][number]
  const scene = { ...createComposition(output), groups: [separate], layers: [cup, water] }
  const { surface, onSelect } = setup(scene)
  fireEvent.pointerDown(surface, { clientX: 218, clientY: 133, pointerId: 1, button: 0 })
  fireEvent.pointerUp(surface, { clientX: 218, clientY: 133, pointerId: 1 })
  expect(onSelect).toHaveBeenCalledWith(cup.id)
})

test('clipped wipe area falls through to the drawable underneath', () => {
  const target = { ...makeLayer('shape', 'wiped', 0, 100), x: .2, y: .2, width: .5, height: .5 }
  const wipe = { ...makeLayer('effect', 'wipe', 0, 100), effect: 'wipe' as const, targetId: target.id, intensity: 1 }
  const scene = { ...createComposition(output), layers: [background, target, wipe] }
  const { surface, onSelect } = setup(scene)
  fireEvent.pointerDown(surface, { clientX: 280, clientY: 80, pointerId: 1, button: 0 })
  fireEvent.pointerUp(surface, { clientX: 280, clientY: 80, pointerId: 1 })
  expect(onSelect).toHaveBeenCalledWith('visible-underneath')
})

test('drag previews in parent coordinates, pauses, and commits once on release', () => {
  const scene = { ...createComposition(output), layers: [background, headline], groups: [group] }
  const { surface, onPosition, onPause } = setup(scene, { selected: 'headline', expanded: new Set(['preset']) })
  fireEvent.pointerDown(surface, { clientX: 100, clientY: 40, pointerId: 1, button: 0 })
  fireEvent.pointerMove(surface, { clientX: 124, clientY: 40, pointerId: 1 })
  expect(onPosition).not.toHaveBeenCalled()
  fireEvent.pointerUp(surface, { clientX: 124, clientY: 40, pointerId: 1 })
  expect(onPause).toHaveBeenCalledOnce()
  expect(onPosition).toHaveBeenCalledOnce()
  expect(onPosition.mock.calls[0]![0]).toMatchObject({ id: 'headline', x: expect.closeTo(.3 + 1 / 30) })
})

test('the first canvas drag selects its target and can position it immediately', () => {
  const scene = { ...createComposition(output), layers: [background, headline], groups: [group] }
  const { surface, onSelect, onPosition } = setup(scene, { expanded: new Set(['preset']) })
  fireEvent.pointerDown(surface, { clientX: 100, clientY: 40, pointerId: 1, button: 0 })
  fireEvent.pointerMove(surface, { clientX: 124, clientY: 40, pointerId: 1 })
  fireEvent.pointerUp(surface, { clientX: 124, clientY: 40, pointerId: 1 })
  expect(onSelect).toHaveBeenCalledWith('headline')
  expect(onPosition.mock.calls[0]![0].x).toBeCloseTo(.3 + 1 / 30)
})

test('position dragging stays within the existing normalized position limits', () => {
  const scene = { ...createComposition(output), layers: [background, headline], groups: [group] }
  const { surface, onPosition } = setup(scene, { selected: 'headline', expanded: new Set(['preset']) })
  fireEvent.pointerDown(surface, { clientX: 100, clientY: 40, pointerId: 1, button: 0 })
  fireEvent.pointerMove(surface, { clientX: 2000, clientY: 40, pointerId: 1 })
  fireEvent.pointerUp(surface, { clientX: 2000, clientY: 40, pointerId: 1 })
  expect(onPosition).toHaveBeenCalledWith({ id: 'headline', x: 2, y: .3 })
})

test('snaps within eight viewport pixels and shows center guides during the preview', () => {
  const moving = { ...makeLayer('shape', 'moving', 0, 100), x: .1, y: .1, width: .2, height: .2 }
  const scene = { ...createComposition(output), layers: [background, moving] }
  const { surface, onPosition } = setup(scene, { selected: 'moving' })
  fireEvent.pointerDown(surface, { clientX: 100, clientY: 50, pointerId: 1, button: 0 })
  fireEvent.pointerMove(surface, { clientX: 208, clientY: 110, pointerId: 1 })
  expect(screen.getByTestId('canvas-position-guide-x')).toBeTruthy()
  expect(screen.getByTestId('canvas-position-guide-y')).toBeTruthy()
  fireEvent.pointerUp(surface, { clientX: 208, clientY: 110, pointerId: 1 })
  expect(onPosition).toHaveBeenCalledWith({ id: 'moving', x: .4, y: .4 })
})

test('escape and a remote position change cancel a drag without committing', () => {
  const scene = { ...createComposition(output), layers: [background, headline], groups: [group] }
  const first = setup(scene, { selected: 'headline', expanded: new Set(['preset']) })
  fireEvent.pointerDown(first.surface, { clientX: 100, clientY: 40, pointerId: 1, button: 0 })
  fireEvent.pointerMove(first.surface, { clientX: 124, clientY: 40, pointerId: 1 })
  fireEvent.keyDown(first.surface, { key: 'Escape' })
  fireEvent.pointerUp(first.surface, { clientX: 124, clientY: 40, pointerId: 1 })
  expect(first.onPosition).not.toHaveBeenCalled()

  const next = setup(scene, { selected: 'headline', expanded: new Set(['preset']) })
  fireEvent.pointerDown(next.surface, { clientX: 100, clientY: 40, pointerId: 2, button: 0 })
  fireEvent.pointerMove(next.surface, { clientX: 124, clientY: 40, pointerId: 2 })
  next.rerender({ ...scene, layers: [background, { ...headline, x: .4 }] })
  fireEvent.pointerUp(next.surface, { clientX: 124, clientY: 40, pointerId: 2 })
  expect(next.onPosition).not.toHaveBeenCalled()
})

test('pointer cancellation and a changed selection both discard the preview', () => {
  const scene = { ...createComposition(output), layers: [background, headline], groups: [group] }
  const first = setup(scene, { selected: 'headline', expanded: new Set(['preset']) })
  fireEvent.pointerDown(first.surface, { clientX: 100, clientY: 40, pointerId: 1, button: 0 })
  fireEvent.pointerMove(first.surface, { clientX: 124, clientY: 40, pointerId: 1 })
  fireEvent.pointerCancel(first.surface, { pointerId: 1 })
  fireEvent.pointerUp(first.surface, { clientX: 124, clientY: 40, pointerId: 1 })
  expect(first.onPosition).not.toHaveBeenCalled()

  const next = setup(scene, { selected: 'headline', expanded: new Set(['preset']) })
  fireEvent.pointerDown(next.surface, { clientX: 100, clientY: 40, pointerId: 2, button: 0 })
  fireEvent.pointerMove(next.surface, { clientX: 124, clientY: 40, pointerId: 2 })
  next.rerender(scene, 'visible-underneath')
  fireEvent.pointerUp(next.surface, { clientX: 124, clientY: 40, pointerId: 2 })
  expect(next.onPosition).not.toHaveBeenCalled()
})
