// @vitest-environment jsdom
import { makeReadyPayload } from './editorFixtures'

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useReducer, useState } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { applyTimelineCommand, type EditSpecV3 } from '@klipmatic/engine'
import { TimelineEditor } from '@/components/editor/TimelineEditor'
import { createEditorHistory, editorHistoryReducer } from '@/components/editor/editorHistory'
import { editorContext, makeEditorSpec } from './editorFixtures'

afterEach(cleanup)

function propsFor(spec: EditSpecV3) {
  const primary = spec.timeline.tracks[0]!
  return {
    spec,
    candidateDuration: 30,
    playhead: 10,
    selected: {
      kind: 'clip' as const,
      trackId: primary.id,
      clipId: primary.clips[0]!.id,
    },
    onPlayheadChange: vi.fn(),
    onSelectionChange: vi.fn(),
    onCommand: vi.fn(),
    canUndo: false,
    canRedo: false,
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    playing: false,
    onTogglePlay: vi.fn(),
    onAssetDrop: vi.fn(),
    onShowShortcuts: vi.fn(),
  }
}

function assetTransfer(assetId: string): DataTransfer {
  const payload = JSON.stringify({ assetId })
  return {
    effectAllowed: 'copy',
    dropEffect: 'copy',
    files: [] as unknown as FileList,
    items: [] as unknown as DataTransferItemList,
    types: ['application/x-klipmatic-asset'],
    clearData: () => undefined,
    getData: (format: string) =>
      format === 'application/x-klipmatic-asset' ? payload : '',
    setData: () => undefined,
    setDragImage: () => undefined,
  }
}

function transitionTransfer(type: 'fade' | 'cross-dissolve' | 'dip-to-black'): DataTransfer {
  const payload = JSON.stringify({ type, duration: 0.5 })
  return {
    effectAllowed: 'copy',
    dropEffect: 'copy',
    files: [] as unknown as FileList,
    items: [] as unknown as DataTransferItemList,
    types: ['application/x-klipmatic-transition'],
    clearData: () => undefined,
    getData: (format: string) =>
      format === 'application/x-klipmatic-transition' ? payload : '',
    setData: () => undefined,
    setDragImage: () => undefined,
  }
}

test('trim handles expose accessible range controls', () => {
  render(<TimelineEditor {...propsFor(makeEditorSpec())} />)

  expect(screen.getByRole('slider', { name: 'Trim awal Video' })).toHaveAttribute(
    'min',
    '0',
  )
  expect(screen.getByRole('slider', { name: 'Trim akhir Video' })).toHaveAttribute(
    'max',
    '30',
  )
})

test('locked track disables destructive timeline actions', () => {
  const source = makeEditorSpec()
  const spec = {
    ...source,
    timeline: {
      ...source.timeline,
      tracks: source.timeline.tracks.map((track) =>
        track.id === source.timeline.primaryTrackId
          ? { ...track, locked: true }
          : track,
      ),
    },
  }
  render(<TimelineEditor {...propsFor(spec)} />)

  expect(screen.getByRole('button', { name: 'Split' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Hapus' })).toBeDisabled()
})

test('expands scene layers underneath their track on the same ruler and zoom', () => {
  const spec = makeEditorSpec()
  const track = spec.timeline.tracks.find(row => row.type === 'video')!
  const clip = track.clips[0]!
  const props = propsFor(spec)
  const renderRows = vi.fn(() => <div key={clip.id}>Lapisan judul</div>)
  render(<TimelineEditor {...props} assets={[{ ...makeReadyPayload().assets[0]!, id: clip.assetId, url: null, sceneExportId: 'scene' }]}
    sceneLayers={{ childSelected: false, renderRows }} />)
  const disclosure = screen.getByRole('button', { name: 'Layer Video' })
  fireEvent.click(disclosure)
  expect(screen.getByText('Lapisan judul')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Video, 30.0 detik' })).toBeVisible()
  expect(screen.getAllByRole('slider', { name: 'Playhead' })).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: 'Perbesar timeline' }))
  expect(renderRows).toHaveBeenLastCalledWith(track, clip, 48, true)
  fireEvent.click(disclosure)
  expect(screen.queryByText('Lapisan judul')).toBeNull()
})

test('trimming an edge follows the time scale and commits once on release', () => {
  const props = propsFor(makeEditorSpec())
  render(<TimelineEditor {...props} />)
  const handle = screen.getByRole('slider', { name: 'Trim akhir Video' })
  fireEvent.pointerDown(handle, { pointerId: 4, clientX: 330 })
  fireEvent.pointerMove(handle, { pointerId: 4, clientX: 258 })
  expect(handle).toHaveValue('28')
  fireEvent.pointerCancel(handle, { pointerId: 4 })
  expect(handle).toHaveValue('30')
  expect(props.onCommand).not.toHaveBeenCalled()
  fireEvent.pointerDown(handle, { pointerId: 6, clientX: 330 })
  fireEvent.pointerUp(handle, { pointerId: 6, clientX: 222 })
  expect(props.onCommand).toHaveBeenCalledTimes(1)
  expect(props.onCommand).toHaveBeenCalledWith({
    type: 'trimClip', trackId: props.selected.trackId, clipId: props.selected.clipId, edge: 'end', sourceTime: 27,
  })
})

test('split dispatches selected clip at the current playhead', async () => {
  const props = propsFor(makeEditorSpec())
  render(<TimelineEditor {...props} />)

  await userEvent.click(screen.getByRole('button', { name: 'Split' }))

  expect(props.onCommand).toHaveBeenCalledWith({
    type: 'splitClip',
    trackId: props.selected.trackId,
    clipId: props.selected.clipId,
    outputTime: 10,
  })
})

test('timeline ruler seeks and zooms on the same scale as the clips', async () => {
  const props = propsFor(makeEditorSpec())
  render(<TimelineEditor {...props} />)

  const ruler = screen.getByRole('slider', { name: 'Playhead' })
  fireEvent.change(ruler, { target: { value: '12' } })
  expect(props.onPlayheadChange).toHaveBeenCalledWith(12)

  const clip = screen.getByRole('button', { name: 'Video, 30.0 detik' })
  const playhead = screen.getByLabelText('Playhead 10.0 detik')
  expect(clip.parentElement).toHaveStyle({ width: '1080px' })
  expect(playhead.style.marginLeft).toBe('360px')

  await userEvent.click(screen.getByRole('button', { name: 'Perbesar timeline' }))
  expect(clip.parentElement).toHaveStyle({ width: '1440px' })
  expect(playhead.style.marginLeft).toBe('480px')

  await userEvent.click(screen.getByRole('button', { name: 'Perkecil timeline' }))
  expect(clip.parentElement).toHaveStyle({ width: '1080px' })
})

test('Fit shows the full duration on every track and refits on resize', () => {
  let resize: () => void = () => undefined
  vi.stubGlobal('ResizeObserver', class {
    constructor(onResize: () => void) { resize = onResize }
    observe() {}
    disconnect() {}
  })
  try {
    const spec = makeEditorSpec()
    spec.timeline.duration = 120
    spec.timeline.tracks.forEach(track => { track.clips[0]!.sourceOut = 120 })
    const { container } = render(<TimelineEditor {...propsFor(spec)} candidateDuration={120} />)
    const viewport = container.querySelector<HTMLElement>('.timeline-scroll')!
    const ruler = screen.getByRole('slider', { name: 'Playhead' })
    const label = container.querySelector('label')!
    let viewportWidth = 390
    Object.defineProperty(viewport, 'clientWidth', { get: () => viewportWidth })
    vi.spyOn(label, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 152, 44))
    viewport.scrollLeft = 240

    const fit = screen.getByRole('button', { name: 'Fit timeline' })
    fireEvent.click(fit)

    expect(fit).toHaveAttribute('aria-pressed', 'true')
    expect(viewport.scrollLeft).toBe(0)
    expect(ruler.parentElement).toHaveStyle({ width: '230px' })
    expect(screen.getByText('2:00', { selector: '[data-tick-edge="end"]' })).toBeVisible()
    for (const name of ['Video', 'Audio', 'Caption']) {
      expect(screen.getByRole('button', { name: `${name}, 120.0 detik` }).parentElement)
        .toHaveStyle({ width: '230px' })
    }

    viewportWidth = 630
    act(() => resize())
    expect(ruler.parentElement).toHaveStyle({ width: '470px' })

    fireEvent.click(screen.getByRole('button', { name: 'Perbesar timeline' }))
    expect(fit).toHaveAttribute('aria-pressed', 'false')
    expect(ruler.parentElement).toHaveStyle({ width: '705px' })
  } finally {
    vi.unstubAllGlobals()
  }
})

test('Fit includes a track that extends beyond the video output', () => {
  const spec = makeEditorSpec()
  const audio = spec.timeline.tracks.find(track => track.type === 'audio')!
  audio.clips[0]!.sourceOut = 60
  const props = propsFor(spec)
  const { container } = render(<TimelineEditor {...props} />)
  const viewport = container.querySelector<HTMLElement>('.timeline-scroll')!
  const ruler = screen.getByRole('slider', { name: 'Playhead' })
  Object.defineProperty(viewport, 'clientWidth', { value: 390 })
  vi.spyOn(container.querySelector('label')!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 152, 44))

  fireEvent.click(screen.getByRole('button', { name: 'Fit timeline' }))

  expect(ruler).toHaveAttribute('max', '60')
  expect(screen.getByRole('button', { name: 'Audio, 60.0 detik' }).parentElement).toHaveStyle({ width: '230px' })
  expect(screen.getByRole('button', { name: 'Video, 30.0 detik' }).parentElement).toHaveStyle({ width: '115px' })
  fireEvent.change(ruler, { target: { value: '48' } })
  expect(props.onPlayheadChange).toHaveBeenCalledWith(30)
})

test('timeline trim and delete update the draft and undo restores both edits', () => {
  const base = makeEditorSpec()
  function TimelineWithHistory() {
    const [history, dispatch] = useReducer(editorHistoryReducer, base, createEditorHistory)
    const [selected, select] = useState<Parameters<typeof TimelineEditor>[0]['selected']>(propsFor(base).selected)
    return <TimelineEditor {...propsFor(base)} spec={history.present} selected={selected} onSelectionChange={select}
      onCommand={command => dispatch({ type: 'push', spec: applyTimelineCommand(history.present, command, editorContext) })}
      canUndo={history.past.length > 0} onUndo={() => dispatch({ type: 'undo' })} />
  }
  render(<TimelineWithHistory />)

  fireEvent.change(screen.getByRole('slider', { name: 'Trim akhir Video' }), { target: { value: '25' } })
  expect(screen.getByRole('button', { name: 'Video, 25.0 detik' })).toBeVisible()

  fireEvent.click(screen.getByRole('button', { name: 'Split' }))
  fireEvent.click(screen.getByRole('button', { name: 'Hapus' }))
  expect(screen.queryByRole('button', { name: 'Video, 10.0 detik' })).toBeNull()

  const undo = screen.getByRole('button', { name: 'Undo' })
  fireEvent.click(undo)
  expect(screen.getByRole('button', { name: 'Video, 10.0 detik' })).toBeVisible()
  fireEvent.click(undo)
  expect(screen.getByRole('button', { name: 'Video, 25.0 detik' })).toBeVisible()
  fireEvent.click(undo)
  expect(screen.getByRole('button', { name: 'Video, 30.0 detik' })).toBeVisible()
})

test('all gesture actions have named button or range alternatives', () => {
  render(<TimelineEditor {...propsFor(makeEditorSpec())} />)

  expect(screen.getByRole('button', { name: 'Split' })).toBeVisible()
  expect(screen.getByRole('button', { name: 'Hapus' })).toBeVisible()
  for (const slider of screen.getAllByRole('slider', { name: /Trim awal/ })) {
    expect(slider).toBeVisible()
  }
  for (const slider of screen.getAllByRole('slider', { name: /Trim akhir/ })) {
    expect(slider).toBeVisible()
  }
})

test('selecting a split clip highlights its layer label and only its own block', () => {
  const source = makeEditorSpec()
  const props = propsFor(source)
  const spec = applyTimelineCommand(source, { type: 'splitClip', trackId: props.selected.trackId,
    clipId: props.selected.clipId, outputTime: 10 }, editorContext)
  render(<TimelineEditor {...props} spec={spec} assetNames={{ 'asset-candidate': 'Klip sumber' }} />)

  expect(screen.getByRole('button', { name: 'Video', pressed: true })).toBeVisible()
  const first = screen.getByRole('button', { name: 'Video, 10.0 detik', pressed: true })
  const second = screen.getByRole('button', { name: 'Video, 20.0 detik', pressed: false })
  expect(first.querySelector('[data-kind="video"]')).toHaveAttribute('data-selected', 'true')
  expect(second.querySelector('[data-kind="video"]')).not.toHaveAttribute('data-selected')
  expect(first).toHaveTextContent('Klip sumber')
})

test('timeline pointer drag commits one move command', () => {
  const source = makeEditorSpec()
  const overlayClip = {
    id: 'overlay-clip',
    assetId: 'asset-image',
    timelineStart: 0,
    sourceIn: 0,
    sourceOut: 5,
    muted: false,
    transform: { x: 0.2, y: 0.2, width: 0.6, height: 0.6 },
  }
  const spec: EditSpecV3 = {
    ...source,
    timeline: {
      ...source.timeline,
      tracks: [...source.timeline.tracks, {
        id: 'overlay-track',
        type: 'video',
        name: 'Images',
        order: source.timeline.tracks.length,
        hidden: false,
        locked: false,
        clips: [overlayClip],
      }],
    },
  }
  const props = {
    ...propsFor(spec),
    selected: {
      kind: 'clip' as const,
      trackId: 'overlay-track',
      clipId: 'overlay-clip',
    },
    playhead: 20,
  }
  render(<TimelineEditor {...props} />)

  const clip = screen.getByRole('button', { name: /Images, 5.0 detik/ })
  fireEvent.pointerDown(clip, { pointerId: 1, clientX: 100 })
  fireEvent.pointerMove(window, { pointerId: 1, clientX: 172 })
  expect(props.onCommand).not.toHaveBeenCalled()
  fireEvent.pointerUp(window, { pointerId: 1, clientX: 172 })

  expect(props.onCommand).toHaveBeenCalledTimes(1)
  expect(props.onCommand).toHaveBeenCalledWith({
    type: 'moveClip',
    trackId: 'overlay-track',
    clipId: 'overlay-clip',
    timelineStart: 2,
  })
})

test('dropping audio on a timeline track uses pointer time', () => {
  const source = makeEditorSpec()
  const spec: EditSpecV3 = {
    ...source,
    timeline: {
      ...source.timeline,
      tracks: source.timeline.tracks.map((track) =>
        track.type === 'audio' ? { ...track, clips: [] } : track,
      ),
    },
  }
  const props = propsFor(spec)
  render(<TimelineEditor {...props} />)
  const dropArea = screen.getByLabelText('Audio timeline drop area')
  vi.spyOn(dropArea, 'getBoundingClientRect').mockReturnValue({
    left: 192,
    top: 0,
    width: 1080,
    height: 64,
    right: 1272,
    bottom: 64,
    x: 192,
    y: 0,
    toJSON: () => ({}),
  })

  const drop = new MouseEvent('drop', { bubbles: true, clientX: 372 })
  Object.defineProperty(drop, 'dataTransfer', {
    value: assetTransfer('asset-audio'),
  })
  fireEvent(dropArea, drop)

  expect(props.onAssetDrop).toHaveBeenCalledWith('asset-audio', {
    timelineStart: 5,
  })
})

test('unsplit primary video explains that split is required', () => {
  const props = propsFor(makeEditorSpec())
  render(<TimelineEditor {...props} />)
  const dropArea = screen.getByLabelText('Video timeline drop area')

  fireEvent.drop(dropArea, {
    dataTransfer: transitionTransfer('cross-dissolve'),
  })

  expect(screen.getByRole('status')).toHaveTextContent('Split clip terlebih dahulu')
  expect(props.onCommand).not.toHaveBeenCalledWith(
    expect.objectContaining({ type: 'addTransition' }),
  )
})

test('dropping on a split joint adds transition and persisted icon is centered', () => {
  const source = makeEditorSpec()
  const primary = source.timeline.tracks[0]!
  const split = applyTimelineCommand(source, {
    type: 'splitClip',
    trackId: primary.id,
    clipId: primary.clips[0]!.id,
    outputTime: 12,
  }, editorContext)
  const props = propsFor(split)
  const { rerender } = render(<TimelineEditor {...props} />)
  const joint = screen.getByRole('button', { name: /Sambungan/ })

  fireEvent.drop(joint, {
    dataTransfer: transitionTransfer('cross-dissolve'),
  })

  expect(props.onCommand).toHaveBeenCalledWith(expect.objectContaining({
    type: 'addTransition',
    transition: expect.objectContaining({
      type: 'cross-dissolve',
      duration: 0.5,
      target: expect.objectContaining({ kind: 'between-clips' }),
    }),
  }))
  const command = props.onCommand.mock.calls.at(-1)![0]
  if (command.type !== 'addTransition') throw new Error('Expected addTransition')
  const withTransition = {
    ...split,
    timeline: {
      ...split.timeline,
      transitions: [command.transition],
    },
  }
  rerender(<TimelineEditor {...propsFor(withTransition)} />)

  expect(screen.getByRole('button', { name: 'Cross Dissolve, 0.5 detik' }))
    .toHaveStyle({ left: `${12 * 36}px` })
})

test('klik joint membuka popover transition di posisi cut', async () => {
  const source = makeEditorSpec()
  const primary = source.timeline.tracks[0]!
  const split = applyTimelineCommand(source, {
    type: 'splitClip',
    trackId: primary.id,
    clipId: primary.clips[0]!.id,
    outputTime: 12,
  }, editorContext)
  const props = propsFor(split)
  render(<TimelineEditor {...props} />)

  await userEvent.click(screen.getByRole('button', { name: /Sambungan/ }))

  expect(props.onSelectionChange).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'joint' }),
  )
  expect(
    screen.getByRole('dialog', { name: 'Tambahkan transition di cut point' }),
  ).toBeVisible()
})

test('popover Add mengirim addTransition dan menutup popover', async () => {
  const source = makeEditorSpec()
  const primary = source.timeline.tracks[0]!
  const split = applyTimelineCommand(source, {
    type: 'splitClip',
    trackId: primary.id,
    clipId: primary.clips[0]!.id,
    outputTime: 12,
  }, editorContext)
  const props = propsFor(split)
  render(<TimelineEditor {...props} />)
  await userEvent.click(screen.getByRole('button', { name: /Sambungan/ }))

  await userEvent.click(screen.getByRole('button', { name: 'Tambahkan transition' }))

  expect(props.onCommand).toHaveBeenCalledWith(expect.objectContaining({
    type: 'addTransition',
    transition: expect.objectContaining({
      type: 'fade',
      duration: 0.5,
      target: expect.objectContaining({ kind: 'between-clips' }),
    }),
  }))
  expect(
    screen.queryByRole('dialog', { name: 'Tambahkan transition di cut point' }),
  ).not.toBeInTheDocument()
})
