// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { DEFAULT_OUTPUT } from '../../../packages/hyperframes/src/contracts'
import { createComposition, makeLayer } from '../../../packages/hyperframes/src/layers'
import { LayerTimeline } from '../components/hyperframes/LayerTimeline'
import LayerCanvasSelection from '../components/hyperframes/LayerCanvasSelection'
import { applyTimelineTiming, beginTimelineGesture, previewTimelineGesture } from '../components/hyperframes/layerTimelineState'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const title = { ...makeLayer('text', 'title', 0, 20), x: 0.2, y: 0.2, width: 0.4, height: 0.4 }
const scene = { ...createComposition(DEFAULT_OUTPUT), layers: [title] }

test('snaps the nearest reachable edge in CSS pixels, preserving the body duration', () => {
  const at = (doc: typeof scene, kind: 'move' | 'start', frame: number, cuts: number[], scale: number, snap: boolean) => {
    const gesture = beginTimelineGesture(doc, 'title', kind, 150, doc.output.duration * doc.output.fps * scale, snap, cuts)!
    return previewTimelineGesture(gesture, (frame - doc.layers[0]!.start) * scale)
  }
  const move = at(scene, 'move', 39, [60], 4, true)
  expect(move).toEqual({ranges: [{id:'title',start:40,end:60}], snappedFrame:60})
  const moved = applyTimelineTiming(scene, move.ranges)
  expect(at(moved as typeof scene, 'start', 49, [48,50], 4, true).snappedFrame).toBe(48)
  expect(at(moved as typeof scene, 'start', 50, [48], 4.1, true).snappedFrame).toBeNull()
  expect(at(scene, 'move', 39, [60], 4, false).ranges[0]?.start).toBe(39)
})

test('preview movement commits once, losing capture discards a resize', () => {
  const commit = vi.fn(),
    preview = vi.fn()
  render(
    <LayerCanvasSelection
      scene={scene}
      frame={5}
      images={{}}
      selected="title"
      expanded={new Set()}
      onSelect={vi.fn()}
      onExpand={vi.fn()}
      onPause={vi.fn()}
      onPreview={preview}
      onCommit={commit}
    />,
  )
  const surface = screen.getByRole('group', { name: 'Canvas layer selection' })
  vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    width: 360,
    height: 640,
  } as DOMRect)
  fireEvent.pointerDown(surface, { button: 0, clientX: 90, clientY: 180, pointerId: 1 })
  fireEvent.pointerMove(surface, { clientX: 114, clientY: 180, pointerId: 1 })
  expect(commit).not.toHaveBeenCalled()
  fireEvent.pointerUp(surface, { clientX: 114, clientY: 180, pointerId: 1 })
  expect(commit).toHaveBeenCalledTimes(1)
  expect(commit.mock.calls[0]![0](scene).layers[0].x).toBeCloseTo(0.2 + 24 / 360)
  fireEvent.pointerDown(screen.getByLabelText('Resize southeast'), {
    button: 0,
    clientX: 216,
    clientY: 384,
    pointerId: 2,
  })
  fireEvent.lostPointerCapture(surface, { pointerId: 2 })
  fireEvent.pointerUp(surface, { clientX: 244, clientY: 400, pointerId: 2 })
  expect(commit).toHaveBeenCalledTimes(1)
})

test('double-click expands a collapsed group and selects its topmost child', () => {
  const group = {
    id: 'g',
    name: 'Text group',
    styleId: 'test',
    presentation: 'grouped' as const,
    start: 0,
    end: 30,
    x: 0,
    y: 0,
    scale: 1,
    opacity: 1,
    hidden: false,
  }
  const grouped = {
    ...scene,
    groups: [group],
    layers: [makeLayer('background', 'back', 0, 30), { ...title, groupId: 'g' }],
  }
  const onSelect = vi.fn(),
    onExpand = vi.fn()
  render(
    <LayerCanvasSelection
      scene={grouped}
      images={{}}
      selected={null}
      expanded={new Set()}
      frame={5}
      onSelect={onSelect}
      onExpand={onExpand}
      onPause={vi.fn()}
      onPreview={vi.fn()}
      onCommit={vi.fn()}
    />,
  )
  const surface = screen.getByLabelText('Canvas layer selection')
  vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    width: 360,
    height: 640,
  } as DOMRect)
  fireEvent.pointerDown(surface, { clientX: 100, clientY: 200, button: 0, pointerId: 1 })
  expect(onSelect).toHaveBeenLastCalledWith('g')
  fireEvent.doubleClick(surface, { clientX: 100, clientY: 200 })
  expect(onExpand).toHaveBeenCalledWith('g')
  expect(onSelect).toHaveBeenLastCalledWith('title')
})

test('a new sibling preserves a frozen snap, changing its cut cancels the drag', () => {
  const commit = vi.fn(),
    preview = vi.fn(),
    select = vi.fn()
  const view = (doc: typeof scene, cuts: number[]) => (
    <LayerTimeline
      scene={doc}
      hostCuts={cuts}
      selected="title"
      frame={0}
      expanded={new Set()}
      trim={null}
      pending={[]}
      loading={false}
      onSeek={vi.fn()}
      onExpand={vi.fn()}
      onSelect={select}
      onRetry={vi.fn()}
      onVisibility={vi.fn()}
      onTimingPreview={preview}
      onTimingCommit={commit}
      onTrimPreview={vi.fn()}
      onTrim={vi.fn()}
    />
  )
  const fixture = render(view(scene, [60]))
  const body = screen.getByRole('button', { name: 'Select Text on timeline' })
  const rect = DOMRect.fromRect({ width: 600 })
  vi.spyOn(body.parentElement!, 'getBoundingClientRect').mockReturnValue(rect)
  const pxPerFrame = rect.width / (scene.output.fps * scene.output.duration)
  const origin = 5 * pxPerFrame
  const end = origin + 39 * pxPerFrame
  const next = { ...scene, layers: [...scene.layers, { ...title, id: 'sibling' }] }
  fireEvent.pointerDown(body, { button: 0, pointerId: 1, clientX: origin })
  fixture.rerender(view(next, [59, 60]))
  fireEvent.pointerMove(body, { pointerId: 1, clientX: end })
  fireEvent.pointerUp(body, { pointerId: 1, clientX: end })
  expect(commit).toHaveBeenCalledWith([{id:'title', start:40, end:60}])
  fireEvent.pointerDown(body, { button: 0, pointerId: 2, clientX: origin })
  fireEvent.pointerMove(body, { pointerId: 2, clientX: end })
  fixture.rerender(view(next, [65]))
  fireEvent.pointerUp(body, { pointerId: 2, clientX: end })
  expect(commit).toHaveBeenCalledTimes(1)
  expect(preview).toHaveBeenLastCalledWith(null)
})
