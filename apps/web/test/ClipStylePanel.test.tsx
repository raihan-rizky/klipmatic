// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import * as engine from '@klipmatic/engine'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { ClipLookPicker } from '@/components/editor/ClipLookPicker'
import { ClipStylePanel } from '@/components/editor/ClipStylePanel'
import { makeEditorSpec } from './editorFixtures'

afterEach(cleanup)

test('can audition a frame with ordinary captions and apply the selected graphics', () => {
  const preview = vi.fn()
  const apply = vi.fn()
  render(<ClipStylePanel
    suggestion={{ presetId: 'word-wipe', hook: 'Cara mengedit video' }}
    duration={45}
    auditioning={false}
    onPreview={preview}
    onCancel={vi.fn()}
    onApply={apply}
  />)
  fireEvent.click(screen.getByText('Gaya klip'))
  fireEvent.change(screen.getByLabelText('Gaya caption'), { target: { value: '' } })
  fireEvent.change(screen.getByLabelText('Bingkai video'), { target: { value: 'device-phone' } })
  fireEvent.click(screen.getByLabelText('Efek film'))
  fireEvent.click(screen.getByRole('button', { name: 'Pratinjau gaya' }))
  const treatment = {
    presetId: null,
    frameId: 'device-phone',
    deviceFit: 'contain',
    film: true,
    hook: '',
  }
  expect(preview).toHaveBeenCalledWith(expect.objectContaining(treatment))
  expect(apply).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Terapkan' }))
  expect(apply).toHaveBeenCalledWith(expect.objectContaining(treatment))
})

test('keeps a speaker label inside the edit when its typed start exceeds the duration', () => {
  const preview = vi.fn()
  const apply = vi.fn()
  render(<ClipStylePanel
    suggestion={{ presetId: 'word-wipe', hook: 'Cara mengedit video' }}
    duration={8}
    auditioning={false}
    onPreview={preview}
    onCancel={vi.fn()}
    onApply={apply}
  />)
  fireEvent.click(screen.getByText('Gaya klip'))
  fireEvent.click(screen.getByText('Label pembicara'))
  fireEvent.change(screen.getByLabelText('Nama'), { target: { value: 'Pembicara' } })
  fireEvent.change(screen.getByLabelText('Mulai label (detik)'), { target: { value: '20' } })
  const speaker = { name: 'Pembicara', role: '', start: 5, duration: 3 }
  fireEvent.click(screen.getByRole('button', { name: 'Pratinjau gaya' }))
  expect(preview).toHaveBeenCalledWith(expect.objectContaining({ speaker }))
  fireEvent.click(screen.getByRole('button', { name: 'Terapkan' }))
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({ speaker }))
})

test('previews a video look without applying the suggested captions and can turn its motion off', () => {
  const preview = vi.fn(), apply = vi.fn()
  render(<ClipStylePanel embedded suggestion={{ presetId: 'word-wipe', hook: 'Buka dengan ini' }} duration={20}
    auditioning={false} onPreview={preview} onCancel={vi.fn()} onApply={apply} />)
  fireEvent.click(screen.getByRole('button', { name: 'Filmstrip' }))
  expect(preview).toHaveBeenCalledWith(expect.objectContaining({ lookId: 'film-strip', presetId: null, hook: '' }))
  expect(apply).not.toHaveBeenCalled()
  fireEvent.click(screen.getByLabelText('Animasi visual'))
  fireEvent.click(screen.getByRole('button', { name: 'Terapkan' }))
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({ lookId: 'film-strip', lookMotion: false, presetId: null }))
})

test('renders each look thumbnail with the active cut, crop and tracked source time', () => {
  const spec = makeEditorSpec()
  const primary = spec.timeline.tracks.find(track => track.id === spec.timeline.primaryTrackId)!.clips[0]!
  spec.crop = { ...spec.crop, focusX: .82 }
  spec.reframe = { assetId: primary.assetId, path: { version: 1, durationSec: 30, keyframes: [{ timeSec: 0, x: .78 }] } }
  const video = document.createElement('video')
  video.dataset.clipId = primary.id
  Object.defineProperties(video, { readyState: { value: 4 }, videoWidth: { value: 1920 } })
  video.currentTime = 7

  const paint = vi.spyOn(engine, 'drawTimelineComposite').mockReturnValue(null)
  const context = { setTransform: vi.fn() } as unknown as CanvasRenderingContext2D
  const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context)
  try {
    const picker = render(<ClipLookPicker onChange={vi.fn()} spec={spec} />)
    picker.rerender(<ClipLookPicker onChange={vi.fn()} spec={spec} video={video} />)
    expect(paint).toHaveBeenCalledTimes(engine.CLIP_VIDEO_LOOKS.length)
    for (const [, layers, frame] of paint.mock.calls) {
      expect(layers[0]).toMatchObject({ clipId: primary.id, assetId: primary.assetId, sourceTime: 7, media: video })
      expect(frame).toMatchObject({ crop: spec.crop, reframe: spec.reframe, captions: { enabled: false } })
    }
  } finally {
    getContext.mockRestore()
    paint.mockRestore()
  }
})
