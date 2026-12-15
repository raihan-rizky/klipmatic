// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { DEFAULT_OUTPUT } from '../../../packages/hyperframes/src/contracts'
import { createComposition, makeLayer } from '../../../packages/hyperframes/src/layers'
import { LayerTimeline } from '../components/hyperframes/LayerTimeline'
import { applyLayerSuggestion, makePendingLayerEditable, trimLayer, type WaitingLayer } from '../components/hyperframes/layerTimelineState'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const headline = { ...makeLayer('text', 'headline', 30, 180), name: 'Headline' }
const later: WaitingLayer = { id: 'caption', kind: 'text', name: 'Caption', status: 'pending', start: 30, end: 210, runId: 'caption-run', before: ['headline'] }

function setup() {
  const scene = { ...createComposition(DEFAULT_OUTPUT), layers: [headline] }
  const onTrim = vi.fn()
  const onTrimPreview = vi.fn()
  const onSelect = vi.fn()
  const onVisibility = vi.fn()
  render(<LayerTimeline scene={scene} pending={[later]} loading frame={60} selected={headline.id} expanded={new Set()} trim={null}
    onSeek={vi.fn()} onSelect={onSelect} onExpand={vi.fn()} onVisibility={onVisibility} onTrim={onTrim} onTrimPreview={onTrimPreview} onRetry={vi.fn()} />)
  return { scene, onTrim, onTrimPreview, onSelect, onVisibility }
}

test('a trim is previewed while dragging and committed once on release', () => {
  const { onTrim, onTrimPreview } = setup()
  const handle = screen.getByRole('slider', { name: 'Trim end of Headline' })
  vi.spyOn(handle.parentElement!, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ width: 450 }))

  fireEvent.pointerDown(handle, { clientX: 180, pointerId: 1, button: 0 })
  fireEvent.pointerMove(handle, { clientX: 240, pointerId: 1 })
  expect(onTrimPreview).toHaveBeenLastCalledWith({ id: 'headline', edge: 'end', frame: 240 })
  expect(onTrim).not.toHaveBeenCalled()
  fireEvent.pointerUp(handle, { clientX: 255, pointerId: 1 })
  expect(onTrim).toHaveBeenCalledWith({ id: 'headline', edge: 'end', frame: 255 })

  fireEvent.pointerDown(handle, { clientX: 180, pointerId: 2, button: 0 })
  fireEvent.pointerMove(handle, { clientX: 100, pointerId: 2 })
  fireEvent.keyDown(handle, { key: 'Escape' })
  fireEvent.pointerUp(handle, { clientX: 100, pointerId: 2 })
  expect(onTrimPreview).toHaveBeenLastCalledWith(null)
  expect(onTrim).toHaveBeenCalledOnce()
})

test('the timeline keeps pending rows selectable and visibility targets the right layer', () => {
  const { onSelect, onVisibility } = setup()
  fireEvent.click(screen.getByRole('button', { name: 'Select Caption on timeline' }))
  expect(onSelect.mock.calls).toEqual([['caption']])
  fireEvent.click(screen.getByRole('button', { name: 'Hide Headline' }))
  expect(onVisibility.mock.calls).toEqual([['headline']])
  expect(screen.queryByRole('slider', { name: 'Trim end of Caption' })).toBeNull()
})

test('manual skeleton edits preserve layout and scoped suggestions preserve unrelated changes', () => {
  const scene = { ...createComposition(DEFAULT_OUTPUT), layers: [headline] }
  const draft = { ...makeLayer('text', later.id, later.start, later.end), name: later.name, x: .25 }
  const adopted = makePendingLayerEditable(scene, { ...later, draft })
  expect(adopted.layers).toEqual([draft, headline])
  expect(makePendingLayerEditable(adopted, later)).toBe(adopted)

  const shortened = trimLayer(adopted, { id: headline.id, edge: 'end', frame: 10 })
  const edited = { ...shortened.layers[1]!, hidden: true }
  const result = applyLayerSuggestion(edited, { id: 'edit', targetId: headline.id, before: headline,
    layer: { ...headline, text: 'New headline', end: 210, hidden: false }, applied: false })
  expect(result).toMatchObject({ text: 'New headline', start: 30, end: 31, hidden: true })
  expect(adopted.layers[1]!.end).toBe(180)
})
