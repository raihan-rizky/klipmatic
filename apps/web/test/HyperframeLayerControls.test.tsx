// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { DEFAULT_OUTPUT } from '../../../packages/hyperframes/src/contracts'
import { createComposition, makeLayer, makeSoundLayer, type LayerGroup } from '../../../packages/hyperframes/src/layers'
import { AddLayerForm } from '../components/hyperframes/AddLayerForm'
import SoundInspector from '../components/hyperframes/LayerInspector'
import { LayerTimeline } from '../components/hyperframes/LayerTimeline'
import {
  applyLayerSuggestion, applyTimelineTiming, beginTimelineGesture, makePendingLayerEditable, previewTimelineGesture,
  moveSound, trimLayer, type LayerTimingChange, type WaitingLayer,
} from '../components/hyperframes/layerTimelineState'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const headline = { ...makeLayer('text', 'headline', 30, 180), name: 'Headline' }
const later: WaitingLayer = { id: 'caption', kind: 'text', name: 'Caption', status: 'pending', start: 30, end: 210, runId: 'caption-run', before: ['headline'] }
const preset: LayerGroup = { id: 'preset', name: 'Preset', styleId: 'preset', start: 20, end: 220, presentation: 'grouped', x: 0, y: 0, scale: 1, opacity: 1, hidden: false }

test('inline layers share the host scale, clip source window and zoom without adding a ruler', () => {
  const scene = { ...createComposition(DEFAULT_OUTPUT), layers: [headline] }
  const rows = (pixelsPerSecond: number) => <LayerTimeline scene={scene} pending={[]} loading={false}
    frame={60} selected={headline.id} expanded={new Set()} trim={null} startFrame={30} endFrame={150}
    inline={{ timelineStart: 8, pixelsPerSecond, snap: true, label: 'Scene layers' }}
    onSeek={vi.fn()} onSelect={vi.fn()} onExpand={vi.fn()} onVisibility={vi.fn()} onTrimPreview={vi.fn()} onTrim={vi.fn()} onRetry={vi.fn()} />
  const { rerender } = render(rows(36))
  const well = () => screen.getByRole('button', { name: 'Select Headline on timeline' }).parentElement!
  expect(well().style.getPropertyValue('--clip-start')).toBe('288px')
  expect(well().style.getPropertyValue('--clip-end')).toBe((8 + 120 / scene.output.fps) * 36 + 'px')
  expect(screen.queryByRole('slider', { name: 'Playhead' })).toBeNull()
  expect(screen.queryByRole('slider', { name: 'Trim end of Headline' })).toBeNull()
  rerender(rows(72))
  expect(well().style.getPropertyValue('--clip-start')).toBe('576px')
})

test('a returned style suggestion preserves a manual keyframe change after a server round trip', () => {
  const before = makeLayer('shape', 'dial', 0, 90)
  before.keyframes = [[0, 0, 0, 1, 0, 1, 1], [100, .2, 0, 1, 0, 1, 1]]
  const current = structuredClone(before)
  current.keyframes![1]![1] = .4
  const layer = { ...structuredClone(before), name: 'Dial in motion' }
  const result = applyLayerSuggestion(current, { id: 'suggest', targetId: before.id, before, layer, applied: false })
  expect(result.name).toBe(layer.name)
  expect(result.keyframes).toEqual(current.keyframes)
})

test('a multi-color vector exposes the actual path colors independently', () => {
  const layer = makeLayer('shape', 'dial', 0, 90)
  if (layer.kind !== 'shape') throw new Error('Expected a shape')
  layer.drawing = ['#112233', '#665544'].map(color => ({ color, stroke: .03, commands: [['M', 0, 0], ['L', 1, 1]] }))
  const change = vi.fn()
  const noop = () => {}
  render(<SoundInspector scene={{ ...createComposition(DEFAULT_OUTPUT), layers: [layer] }} layer={layer}
    images={{}} pending={[]} prompt="" busy={false} generationEnabled onLayer={change}
    onGroup={noop} onApplyStarterPrompt={noop} onGroupShift={noop} onEndEdit={noop} onMove={noop} onRemove={noop} onDetach={noop} onSelect={noop}
    onVisibility={noop} onEditPending={noop} onRetry={noop} onPromptChange={noop} onSendPrompt={noop}
    onAcceptSuggestion={noop} onCopySuggestion={noop} onImage={noop} />)
  expect(screen.queryByLabelText('Color')).toBeNull()
  fireEvent.change(screen.getByLabelText('Path 2 color'), { target: { value: '#abcdef' } })
  expect(change.mock.calls[0]?.[1].drawing).toEqual([layer.drawing[0], { ...layer.drawing[1], color: '#abcdef' }])
})

test('searches and filters the built-in sound library for manual insertion', () => {
  const onSound = vi.fn(() => true)
  render(<AddLayerForm images={{}} targets={[]} enabled={false} busy={false} onAdd={vi.fn()} onPrompt={vi.fn()} onSound={onSound} />)
  fireEvent.click(screen.getByText('Add layer'))
  fireEvent.change(screen.getByLabelText('Layer type'), { target: { value: 'sound' } })
  fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'Foley' } })
  fireEvent.change(screen.getByLabelText('Search sounds'), { target: { value: 'metal latch' } })
  const select = screen.getByLabelText('Sound effect')
  const option = within(select).getByRole('option', { name: 'Metal latch' }) as HTMLOptionElement
  fireEvent.change(select, { target: { value: option.value } })
  fireEvent.click(screen.getByRole('button', { name: 'Add sound effect' }))
  expect(onSound).toHaveBeenCalledWith('builtin:sfx:kenney-rpg-audio-metal-latch')
})

test('trimming advances a sound offset while moving preserves its length and offset', () => {
  const cue = makeSoundLayer('whoosh', 'builtin:sfx:whoosh', 10, 300, 30)
  const document = { ...createComposition(DEFAULT_OUTPUT), layers: [cue] }
  const trimmed = trimLayer(document, { id: cue.id, edge: 'start', frame: 13 }).layers[0]!
  expect(trimmed).toMatchObject({ start: 13, sourceOffset: 3, end: 27 })
  expect(moveSound(trimmed as typeof cue, 20, 300)).toMatchObject({ start: 20, sourceOffset: 3, end: 34 })
  const moved = applyTimelineTiming(document, [{ id: cue.id, start: 20, end: 37 }])
  expect(moved.layers[0]).toMatchObject({ start: 20, sourceOffset: 0, end: 37 })
  const pointerTrim = applyTimelineTiming(document, [{ id: cue.id, start: 13, end: 27 }])
  expect(pointerTrim.layers[0]).toMatchObject({ start: 13, sourceOffset: 3, end: 27 })
})

test('typing a new start applies the source trim once from the original start', async () => {
  const cue = makeSoundLayer('pop', 'builtin:sfx:pop', 30, 300, 30)
  const onEdit = vi.fn()
  const noop = () => {}
  function InspectorFixture() {
    const [layer, setLayer] = useState(cue)
    return <SoundInspector scene={{ ...createComposition(DEFAULT_OUTPUT), layers: [layer] }} layer={layer}
      images={{}} pending={[]} prompt="" busy={false} generationEnabled
      onLayer={(_id, patch) => { onEdit(patch); setLayer(current => ({ ...current, ...patch } as typeof cue)) }}
      onGroup={noop} onApplyStarterPrompt={noop} onGroupShift={noop} onEndEdit={noop} onMove={noop} onRemove={noop} onDetach={noop} onSelect={noop}
      onVisibility={noop} onEditPending={noop} onRetry={noop} onPromptChange={noop} onSendPrompt={noop}
      onAcceptSuggestion={noop} onCopySuggestion={noop} onImage={noop} />
  }
  render(<InspectorFixture />)
  const user = userEvent.setup()
  const control = screen.getByRole('spinbutton', { name: 'Start (frame)' })
  await user.clear(control)
  await user.type(control, '32')
  await user.keyboard('{Enter}')
  expect(onEdit.mock.calls).toEqual([[{ start: 32, sourceOffset: 2 }]])
})

function setup() {
  const scene = { ...createComposition(DEFAULT_OUTPUT), layers: [headline] }
  const onTrim = vi.fn()
  const onTrimPreview = vi.fn()
  const onSelect = vi.fn()
  const onVisibility = vi.fn()
  const timeline = (document = scene, selected = headline.id) => <LayerTimeline
    scene={document} pending={[later]} loading frame={60} selected={selected} expanded={new Set()} trim={null}
    onSeek={vi.fn()} onSelect={onSelect} onExpand={vi.fn()} onVisibility={onVisibility} onTrim={onTrim} onTrimPreview={onTrimPreview} onRetry={vi.fn()} />
  const view = render(timeline())
  const show = (document: typeof scene, selected: string) => view.rerender(timeline(document, selected))
  return { scene, onTrim, onTrimPreview, onSelect, onVisibility, show }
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

test('row statuses replace the generic ready and pending subtitles', () => {
  const scene = { ...createComposition(DEFAULT_OUTPUT), layers: [headline] }
  const view = render(<LayerTimeline scene={scene} pending={[later]} rowStatuses={{ headline: 'Waiting for Caption', caption: 'Generating layers' }}
    loading={false} frame={60} selected={headline.id} expanded={new Set()} trim={null}
    onSeek={vi.fn()} onSelect={vi.fn()} onExpand={vi.fn()} onVisibility={vi.fn()} onTrim={vi.fn()} onTrimPreview={vi.fn()} onRetry={vi.fn()} />)
  expect(screen.getByText('Waiting for Caption')).toBeTruthy()
  expect(view.container.querySelector('[data-layer-id="caption"] [aria-hidden="true"] span')?.textContent).toBe('Generating layers')
})

test('changing selection mid-drag clears its preview and lets the next layer be trimmed', () => {
  const { scene, show, onTrim, onTrimPreview } = setup()
  const original = screen.getByRole('slider', { name: 'Trim end of Headline' })
  vi.spyOn(original.parentElement!, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ width: 450 }))
  fireEvent.pointerDown(original, { clientX: 180, pointerId: 1, button: 0 })
  fireEvent.pointerMove(original, { clientX: 240, pointerId: 1 })
  expect(onTrimPreview).toHaveBeenLastCalledWith({ id: 'headline', edge: 'end', frame: 240 })

  const caption = { ...makeLayer('text', later.id, later.start, later.end), name: later.name }
  const ready = { ...scene, layers: [headline, caption] }
  show(ready, headline.id)
  expect(onTrimPreview).toHaveBeenLastCalledWith({ id: 'headline', edge: 'end', frame: 240 })
  show(ready, caption.id)
  expect(onTrimPreview).toHaveBeenLastCalledWith(null)

  const next = screen.getByRole('slider', { name: 'Trim end of Caption' })
  vi.spyOn(next.parentElement!, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ width: 450 }))
  fireEvent.pointerDown(next, { clientX: 210, pointerId: 2, button: 0 })
  fireEvent.pointerUp(next, { clientX: 270, pointerId: 2 })
  expect(onTrim.mock.calls).toEqual([[{ id: caption.id, edge: 'end', frame: 270 }]])
})

test('a drag cannot commit against a timing range that changed during the gesture', () => {
  const { scene, show, onTrim, onTrimPreview } = setup()
  const handle = screen.getByRole('slider', { name: 'Trim end of Headline' })
  vi.spyOn(handle.parentElement!, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ width: 450 }))
  fireEvent.pointerDown(handle, { clientX: 180, pointerId: 1, button: 0 })
  fireEvent.pointerMove(handle, { clientX: 130, pointerId: 1 })
  expect(onTrimPreview).toHaveBeenLastCalledWith({ id: 'headline', edge: 'end', frame: 130 })

  show({ ...scene, layers: [{ ...headline, start: 150 }] }, headline.id)
  fireEvent.pointerUp(handle, { clientX: 130, pointerId: 1 })
  expect(onTrimPreview).toHaveBeenLastCalledWith(null)
  expect(onTrim).not.toHaveBeenCalled()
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

test('timeline movement snaps either body edge to frozen targets at eight CSS pixels', () => {
  const scene = {
    ...createComposition({ ...DEFAULT_OUTPUT, duration: 10, fps: 30 }),
    groups: [preset],
    layers: [headline],
  }
  const gesture = beginTimelineGesture(scene, 'headline', 'move', 60, 600, true)!
  expect(previewTimelineGesture(gesture, 55)).toEqual({
    ranges: [{ id: 'headline', start: 60, end: 210 }],
    snappedFrame: 60,
  })

  const nearby = { ...makeLayer('shape', 'nearby', 210, 250), name: 'Nearby' }
  const endSnapScene = { ...scene, layers: [headline, nearby] }
  const endSnap = beginTimelineGesture(endSnapScene, 'headline', 'move', 10, 600, true)!
  expect(previewTimelineGesture(endSnap, 55)).toEqual({
    ranges: [{ id: 'headline', start: 60, end: 210 }],
    snappedFrame: 210,
  })
  const endTrim = beginTimelineGesture(endSnapScene, 'headline', 'end', 10, 600, true)!
  expect(previewTimelineGesture(endTrim, 55)).toEqual({
    ranges: [{ id: 'headline', start: 30, end: 210 }],
    snappedFrame: 210,
  })

  const tied = { ...makeLayer('shape', 'tied', 60, 90), name: 'Tied' }
  const tieScene = { ...scene, layers: [headline, tied] }
  const tie = beginTimelineGesture(tieScene, 'headline', 'move', 56, 600, true)!
  expect(previewTimelineGesture(tie, 55)).toMatchObject({ ranges: [{ start: 56, end: 206 }], snappedFrame: 56 })
})

test('a child move clamps to its parent and preserves a legacy range that cannot fit', () => {
  const group = preset
  const child = { ...headline, groupId: group.id }
  const scene = { ...createComposition({ ...DEFAULT_OUTPUT, duration: 10, fps: 30 }), groups: [group], layers: [child] }
  const clamped = previewTimelineGesture(beginTimelineGesture(scene, child.id, 'move', 60, 600, false)!, 900)
  expect(clamped.ranges).toEqual([{ id: child.id, start: 70, end: 220 }])

  const tooLong = { ...child, start: 0, end: 250 }
  const legacyScene = { ...scene, layers: [tooLong] }
  const legacyGesture = beginTimelineGesture(legacyScene, tooLong.id, 'move', 60, 600, false)!
  expect(previewTimelineGesture(legacyGesture, 120).ranges).toEqual([])
})

test('a ready child stays movable inside a parent while its sibling is pending', () => {
  const group = preset
  const child = { ...headline, groupId: group.id }
  const sibling: WaitingLayer = { ...later, id: 'waiting-child', groupId: group.id }
  const scene = { ...createComposition({ ...DEFAULT_OUTPUT, duration: 10, fps: 30 }), groups: [group], layers: [child] }
  const onTimingCommit = vi.fn()
  const onTimingPreview = vi.fn()
  render(<LayerTimeline scene={scene} pending={[sibling]} loading={false} frame={60} selected={child.id} expanded={new Set([group.id])} trim={null}
    onSeek={vi.fn()} onSelect={vi.fn()} onExpand={vi.fn()} onVisibility={vi.fn()} onTrim={vi.fn()} onTrimPreview={vi.fn()} onRetry={vi.fn()}
    onTimingCommit={onTimingCommit} onTimingPreview={onTimingPreview} />)
  const hit = screen.getByRole('button', { name: 'Select Headline on timeline' })
  const track = hit.parentElement!
  vi.spyOn(track, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ width: 600 }))
  fireEvent.pointerDown(hit, { clientX: 100, pointerId: 4, button: 0 })
  fireEvent.pointerMove(hit, { clientX: 120, pointerId: 4 })
  expect(onTimingPreview).toHaveBeenLastCalledWith({ ranges: [{ id: child.id, start: 40, end: 190 }], snappedFrame: null })
  fireEvent.pointerUp(hit, { clientX: 120, pointerId: 4 })
  expect(onTimingCommit).toHaveBeenCalledOnce()
  expect(onTimingCommit).toHaveBeenCalledWith([{ id: child.id, start: 40, end: 190 }])
})

test('a group moves with its ready children and stays fixed while a child slot is pending', () => {
  const child = { ...headline, groupId: preset.id }
  const scene = { ...createComposition({ ...DEFAULT_OUTPUT, duration: 10, fps: 30 }), groups: [preset], layers: [child] }
  const pendingSibling: WaitingLayer = { ...later, id: 'later-child', groupId: preset.id }
  const onTimingCommit = vi.fn()
  const onTimingPreview = vi.fn()
  const timeline = (slots: WaitingLayer[]) => <LayerTimeline scene={scene} pending={slots} loading={false} frame={60} selected={preset.id} expanded={new Set()} trim={null}
    onSeek={vi.fn()} onSelect={vi.fn()} onExpand={vi.fn()} onVisibility={vi.fn()} onTrim={vi.fn()} onTrimPreview={vi.fn()} onRetry={vi.fn()}
    onTimingCommit={onTimingCommit} onTimingPreview={onTimingPreview} />
  const view = render(timeline([pendingSibling]))
  let hit = screen.getByRole('button', { name: 'Select Preset on timeline' })
  vi.spyOn(hit.parentElement!, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ width: 600 }))
  fireEvent.pointerDown(hit, { clientX: 100, pointerId: 6, button: 0 })
  fireEvent.pointerMove(hit, { clientX: 120, pointerId: 6 })
  fireEvent.pointerUp(hit, { clientX: 120, pointerId: 6 })
  expect(onTimingPreview).not.toHaveBeenCalled()
  expect(onTimingCommit).not.toHaveBeenCalled()

  view.rerender(timeline([]))
  hit = screen.getByRole('button', { name: 'Select Preset on timeline' })
  vi.spyOn(hit.parentElement!, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ width: 600 }))
  fireEvent.pointerDown(hit, { clientX: 100, pointerId: 7, button: 0 })
  fireEvent.pointerMove(hit, { clientX: 120, pointerId: 7 })
  expect(onTimingPreview).toHaveBeenLastCalledWith({ ranges: [
    { id: preset.id, start: 30, end: 230 }, { id: child.id, start: 40, end: 190 },
  ], snappedFrame: null })
  fireEvent.pointerUp(hit, { clientX: 120, pointerId: 7 })
  expect(onTimingCommit).toHaveBeenCalledOnce()
})

test('the timeline exposes zoom and Fit, and zoom keeps the playhead in view', () => {
  const { scene } = setup()
  const viewport = screen.getByLabelText('Timeline scroll area')
  Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: 400 })
  Object.defineProperty(viewport, 'scrollLeft', { configurable: true, writable: true, value: 0 })
  vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ width: 400 }))
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
  expect(screen.getByRole('button', { name: 'Zoom in' })).toBeTruthy()
  expect(viewport.scrollLeft).toBeGreaterThan(0)
  fireEvent.click(screen.getByRole('button', { name: 'Fit timeline' }))
  expect(viewport.scrollLeft).toBe(0)
})

test('timing commits preserve independent layers that arrived after the gesture began', () => {
  const other = { ...makeLayer('shape', 'newly-ready', 200, 290), name: 'Newly ready' }
  const scene = { ...createComposition(DEFAULT_OUTPUT), layers: [headline, other] }
  const next = applyTimelineTiming(scene, [{ id: headline.id, start: 40, end: 190 }])
  expect(next.layers[0]).toMatchObject({ id: headline.id, start: 40, end: 190 })
  expect(next.layers[1]).toBe(other)
  expect(next.layers).toContain(other)
})

test('Escape cancels a timing gesture and an independent arrival does not change the captured preview', () => {
  const scene = { ...createComposition(DEFAULT_OUTPUT), layers: [headline] }
  const onTimingCommit = vi.fn()
  const onTimingPreview = vi.fn()
  const timeline = (document = scene) => <LayerTimeline scene={document} pending={[later]} loading={false} frame={60} selected={headline.id} expanded={new Set()} trim={null}
    onSeek={vi.fn()} onSelect={vi.fn()} onExpand={vi.fn()} onVisibility={vi.fn()} onTrim={vi.fn()} onTrimPreview={vi.fn()} onRetry={vi.fn()}
    onTimingCommit={onTimingCommit} onTimingPreview={onTimingPreview} />
  const view = render(timeline())
  const hit = screen.getByRole('button', { name: 'Select Headline on timeline' })
  vi.spyOn(hit.parentElement!, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ width: 600 }))
  fireEvent.pointerDown(hit, { clientX: 100, pointerId: 5, button: 0 })
  fireEvent.pointerMove(hit, { clientX: 120, pointerId: 5 })
  const preview = onTimingPreview.mock.calls.at(-1)?.[0]
  const arrived = { ...headline, id: 'newly-ready', start: 58, end: 80 }
  view.rerender(timeline({ ...scene, layers: [headline, arrived] }))
  fireEvent.pointerMove(hit, { clientX: 120, pointerId: 5 })
  expect(onTimingPreview.mock.calls.at(-1)?.[0]).toEqual(preview)
  fireEvent.keyDown(hit, { key: 'Escape' })
  expect(onTimingPreview).toHaveBeenLastCalledWith(null)
  fireEvent.pointerUp(hit, { clientX: 120, pointerId: 5 })
  expect(onTimingCommit).not.toHaveBeenCalled()
})

test('pointer loss and a remote parent timing change cancel a child preview', () => {
  const child = { ...headline, groupId: preset.id }
  const scene = { ...createComposition({ ...DEFAULT_OUTPUT, duration: 10, fps: 30 }), groups: [preset], layers: [child] }
  const onTimingCommit = vi.fn()
  const onTimingPreview = vi.fn()
  const timeline = (document = scene) => <LayerTimeline scene={document} pending={[]} loading={false} frame={60} selected={child.id} expanded={new Set([preset.id])} trim={null}
    onSeek={vi.fn()} onSelect={vi.fn()} onExpand={vi.fn()} onVisibility={vi.fn()} onTrim={vi.fn()} onTrimPreview={vi.fn()} onRetry={vi.fn()}
    onTimingCommit={onTimingCommit} onTimingPreview={onTimingPreview} />
  const view = render(timeline())
  let hit = screen.getByRole('button', { name: 'Select Headline on timeline' })
  vi.spyOn(hit.parentElement!, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ width: 600 }))
  fireEvent.pointerDown(hit, { clientX: 100, pointerId: 8, button: 0 })
  fireEvent.pointerMove(hit, { clientX: 120, pointerId: 8 })
  fireEvent.pointerCancel(hit, { pointerId: 8 })
  expect(onTimingPreview).toHaveBeenLastCalledWith(null)
  fireEvent.pointerUp(hit, { clientX: 120, pointerId: 8 })
  expect(onTimingCommit).not.toHaveBeenCalled()

  fireEvent.pointerDown(hit, { clientX: 100, pointerId: 9, button: 0 })
  fireEvent.pointerMove(hit, { clientX: 120, pointerId: 9 })
  view.rerender(timeline({ ...scene, groups: [{ ...preset, end: 230 }] }))
  expect(onTimingPreview).toHaveBeenLastCalledWith(null)
  fireEvent.pointerUp(hit, { clientX: 120, pointerId: 9 })
  expect(onTimingCommit).not.toHaveBeenCalled()
})

test('the timing interface commits integer frame changes with Arrow keys', () => {
  const scene = { ...createComposition(DEFAULT_OUTPUT), layers: [headline] }
  const onTimingCommit = vi.fn<(ranges: LayerTimingChange[]) => void>()
  const view = render(<LayerTimeline scene={scene} pending={[]} loading={false} frame={60} selected={headline.id} expanded={new Set()} trim={null}
    onSeek={vi.fn()} onSelect={vi.fn()} onExpand={vi.fn()} onVisibility={vi.fn()} onTrim={vi.fn()} onTrimPreview={vi.fn()} onRetry={vi.fn()}
    onTimingCommit={onTimingCommit} onTimingPreview={vi.fn()} />)
  const hit = screen.getByRole('button', { name: 'Select Headline on timeline' })
  hit.focus()
  fireEvent.keyDown(hit, { key: 'ArrowRight' })
  expect(onTimingCommit).toHaveBeenCalledWith([{ id: headline.id, start: 31, end: 181 }])
  const startHandle = view.container.querySelector<HTMLInputElement>('[data-edge="start"]')!
  fireEvent.keyDown(startHandle, { key: 'ArrowRight' })
  expect(onTimingCommit).toHaveBeenNthCalledWith(2, [{ id: headline.id, start: 31, end: 180 }])
})

test('a suggested color edit does not restore a stale generated alternate after a manual text edit', () => {
  const original = { ...makeLayer('text', 'headline', 0, 90), text: 'A longer generated phrase',
    textFit: { minSize: .04, maxReadingUnits: 3, alternate: 'The original phrase' } }
  const current = { ...original, text: 'Author revised the wording', textFit: null }
  const suggestion = { id: 'color-edit', targetId: original.id, before: original,
    layer: { ...structuredClone(original), color: '#180a05' }, applied: false }
  expect(applyLayerSuggestion(current, suggestion)).toEqual({ ...current, color: '#180a05' })
})
