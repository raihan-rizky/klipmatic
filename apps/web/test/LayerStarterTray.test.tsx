// @vitest-environment jsdom
import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { DEFAULT_OUTPUT } from '../../../packages/hyperframes/src/contracts'
import { createComposition } from '../../../packages/hyperframes/src/layers'
import { LayerStarterTray } from '../components/hyperframes/LayerStarterTray'
import { LayerTimeline } from '../components/hyperframes/LayerTimeline'
import { layerStarterDragType, transitionStarterDragType } from '../components/hyperframes/layerTimelineState'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

test('adds a starter without dragging and gives the browser its opener', () => {
  const onAdd = vi.fn()
  const onBrowse = vi.fn()
  render(<LayerStarterTray onAdd={onAdd} onBrowse={onBrowse} />)

  fireEvent.click(screen.getByRole('button', { name: 'Add Bauhaus Shapes at the playhead' }))
  expect(onAdd).toHaveBeenCalledWith('bauhaus-shapes')
  const browse = screen.getByRole('button', { name: 'Browse all' })
  fireEvent.click(browse)
  expect(onBrowse).toHaveBeenCalledWith(browse)
})

test('offers background and sound starters, and enables transition when a scene cut is available', () => {
  const onAdd = vi.fn()
  const onBrowse = vi.fn()
  const { rerender } = render(<LayerStarterTray onAdd={onAdd} onBrowse={onBrowse} />)
  fireEvent.click(screen.getByRole('button', { name: 'Add Background at the playhead' }))
  fireEvent.click(screen.getByRole('button', { name: 'Add Sound effect at the playhead' }))
  const transition = screen.getByRole<HTMLButtonElement>('button', { name: 'Add transition to nearest scene cut' })
  expect(transition.disabled).toBe(true)
  expect(screen.getByText('Transition').closest('[draggable]')?.getAttribute('draggable')).toBe('false')

  rerender(<LayerStarterTray canAddTransition onAdd={onAdd} onBrowse={onBrowse} />)
  expect(transition.disabled).toBe(false)
  const transfer = { setData: vi.fn() }
  fireEvent.dragStart(screen.getByText('Transition').closest('[draggable]')!, { dataTransfer: transfer })
  expect(transfer.setData).toHaveBeenCalledWith(transitionStarterDragType, 'transition')
  fireEvent.click(transition)
  expect(onAdd.mock.calls).toEqual([['background'], ['sound-effect'], ['transition']])
})

test('places a starter at the timeline drop frame and rejects unrelated or read-only drops', () => {
  const onDropStarter = vi.fn()
  const onClearSelection = vi.fn()
  const scene = createComposition(DEFAULT_OUTPUT)
  const timeline = (readOnly = false) => <LayerTimeline scene={scene} pending={[]} loading={false} frame={60}
    selected={null} expanded={new Set()} trim={null} startFrame={30} endFrame={150} readOnly={readOnly}
    onDropStarter={onDropStarter} onClearSelection={onClearSelection} onSeek={vi.fn()} onSelect={vi.fn()}
    onExpand={vi.fn()} onRetry={vi.fn()} onVisibility={vi.fn()} onTrimPreview={vi.fn()} onTrim={vi.fn()} />
  const { rerender } = render(timeline())
  const target = screen.getByRole('region', { name: 'Timeline scroll area' })
  const rulerWell = screen.getByRole('slider', { name: 'Playhead' }).parentElement!
  vi.spyOn(rulerWell, 'getBoundingClientRect').mockReturnValue({ left: 100, right: 300, width: 200 } as DOMRect)
  const transfer = { types: [layerStarterDragType], getData: () => 'bauhaus-shapes' }
  function dragEvent(type: 'dragOver' | 'drop', x: number, dataTransfer = transfer) {
    const event = createEvent[type](target, { dataTransfer })
    Object.defineProperty(event, 'clientX', { value: x })
    fireEvent(target, event)
    return event
  }

  fireEvent.click(target)
  expect(onClearSelection).toHaveBeenCalledOnce()
  expect(dragEvent('dragOver', 200).defaultPrevented).toBe(true)
  expect(target.closest('section')!.getAttribute('data-starter-drop')).toBe('true')
  dragEvent('drop', 200)
  expect(target.closest('section')!.hasAttribute('data-starter-drop')).toBe(false)
  dragEvent('drop', 300)
  expect(onDropStarter.mock.calls).toEqual([['bauhaus-shapes', 90], ['bauhaus-shapes', 149]])

  dragEvent('drop', 50)
  dragEvent('drop', 200, { ...transfer, types: ['text/plain'] })
  rerender(timeline(true))
  dragEvent('drop', 200)
  expect(onDropStarter).toHaveBeenCalledTimes(2)
})

test('snaps a transition drop to the nearest visible eligible scene cut', () => {
  const onDropStarter = vi.fn()
  const scene = createComposition(DEFAULT_OUTPUT)
  const timeline = (frames: number[]) => <LayerTimeline scene={scene} pending={[]} loading={false} frame={60}
    selected={null} expanded={new Set()} trim={null} startFrame={30} endFrame={150} transitionStarterFrames={frames}
    onDropStarter={onDropStarter} onSeek={vi.fn()} onSelect={vi.fn()} onExpand={vi.fn()}
    onRetry={vi.fn()} onVisibility={vi.fn()} onTrimPreview={vi.fn()} onTrim={vi.fn()} />
  const { rerender } = render(timeline([20, 70, 120]))
  const target = screen.getByRole('region', { name: 'Timeline scroll area' })
  const rulerWell = screen.getByRole('slider', { name: 'Playhead' }).parentElement!
  vi.spyOn(rulerWell, 'getBoundingClientRect').mockReturnValue({ left: 100, right: 300, width: 200 } as DOMRect)
  const transfer = { types: [transitionStarterDragType], getData: () => 'transition' }
  function dropAt(x: number) {
    const event = createEvent.drop(target, { dataTransfer: transfer })
    Object.defineProperty(event, 'clientX', { value: x })
    fireEvent(target, event)
    return event
  }

  expect(dropAt(100).defaultPrevented).toBe(true)
  expect(dropAt(260).defaultPrevented).toBe(true)
  rerender(timeline([]))
  expect(dropAt(200).defaultPrevented).toBe(false)
  expect(onDropStarter.mock.calls).toEqual([['transition', 70], ['transition', 120]])
})
