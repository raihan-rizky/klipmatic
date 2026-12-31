// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { AssetInspector } from '@/components/editor/AssetInspector'
import { CaptionControls } from '@/components/editor/CaptionControls'
import { CropControls } from '@/components/editor/CropControls'
import { TimelinePreview } from '@/components/editor/TimelinePreview'
import { TransitionInspector } from '@/components/editor/TransitionInspector'
import { makeEditorSpec, makeSpecWithTransition } from './editorFixtures'
import type { ResolvedMediaAsset } from '@/lib/clipTypes'

afterEach(cleanup)

test('fits older captions to the video by default and allows a saved opt-out', () => {
  const spec = makeEditorSpec()
  const change = vi.fn()
  const { rerender } = render(<CaptionControls spec={{ ...spec, captions: { ...spec.captions, fitToVideo: undefined } }} onCommand={change} />)
  const toggle = screen.getByRole('checkbox', { name: /Pas otomatis ke video/ })
  expect(toggle).toBeChecked()
  fireEvent.click(toggle)
  expect(change).toHaveBeenCalledWith({ type: 'updateCaptions', captions: { fitToVideo: false } })
  rerender(<CaptionControls spec={{ ...spec, captions: { ...spec.captions, fitToVideo: false } }} onCommand={change} readOnly />)
  expect(toggle).not.toBeChecked()
  expect(toggle).toBeDisabled()
})

test('caption background color and opacity can be changed independently', () => {
  const spec = makeEditorSpec()
  const change = vi.fn()
  render(<CaptionControls spec={spec} onCommand={change} />)
  fireEvent.change(screen.getByLabelText('Warna latar'), { target: { value: '#778833' } })
  expect(change.mock.lastCall?.[0].captions.backgroundColor.toLowerCase()).toBe('#778833b3')
  const opacity = screen.getByLabelText('Opasitas latar (%)')
  fireEvent.change(opacity, { target: { value: '0' } })
  fireEvent.blur(opacity)
  expect(change.mock.lastCall?.[0].captions.backgroundColor).toBe('#00000000')
})

test('crop panel exposes manual and face focus controls', () => {
  render(
    <CropControls
      spec={makeEditorSpec()}
      onCommand={vi.fn()}
      onAutoFocus={vi.fn()}
    />,
  )

  expect(screen.getByLabelText('Fokus horizontal')).toBeVisible()
  expect(screen.getByLabelText('Zoom')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Deteksi wajah' })).toBeVisible()
})

test('following a saved face path keeps the manual focus available after switching back', () => {
  const spec = makeEditorSpec()
  const reframe = { assetId: 'asset-candidate', path: { version: 1 as const, durationSec: 30, keyframes: [{ timeSec: 0, x: 0.25 }] } }
  const onCommand = vi.fn()
  const onAutoFocus = vi.fn()
  const { rerender } = render(<CropControls spec={spec} reframeSuggestion={reframe} onCommand={onCommand} onAutoFocus={onAutoFocus} />)
  fireEvent.click(screen.getByRole('button', { name: 'Ikuti wajah' }))
  expect(onCommand).toHaveBeenLastCalledWith({ type: 'setReframe', reframe })
  rerender(<CropControls spec={{ ...spec, reframe }} onCommand={onCommand} onAutoFocus={onAutoFocus} />)
  expect(screen.getByRole('button', { name: 'Ikuti wajah' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.queryByLabelText('Fokus horizontal')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Atur sendiri' }))
  expect(onCommand).toHaveBeenLastCalledWith({ type: 'setReframe' })
  rerender(<CropControls spec={spec} reframeSuggestion={reframe} onCommand={onCommand} onAutoFocus={onAutoFocus} />)
  expect(screen.getByLabelText('Fokus horizontal')).toHaveValue(String(spec.crop.focusX))
})

test('caption panel can disable captions', async () => {
  const user = userEvent.setup()
  const onCommand = vi.fn()
  render(<CaptionControls spec={makeEditorSpec()} onCommand={onCommand} />)

  await user.click(
    screen.getByRole('checkbox', { name: 'Tampilkan caption' }),
  )

  expect(onCommand).toHaveBeenCalledWith({
    type: 'updateCaptions',
    captions: { enabled: false },
  })
})

test('caption panel updates global horizontal position', () => {
  const onCommand = vi.fn()
  render(<CaptionControls spec={makeEditorSpec()} onCommand={onCommand} />)

  const x = screen.getByRole('spinbutton', { name: 'X (%)' })
  fireEvent.change(x, { target: { value: '30' } })
  fireEvent.blur(x)

  expect(onCommand).toHaveBeenCalledWith({
    type: 'updateCaptions',
    captions: { positionX: 0.3 },
  })
})

test('caption panel changes the font and line limits independently', () => {
  const onCommand = vi.fn()
  render(<CaptionControls spec={makeEditorSpec()} onCommand={onCommand} />)
  fireEvent.change(screen.getByLabelText('Font caption'), { target: { value: '"Playfair Display", Georgia, serif' } })
  fireEvent.change(screen.getByLabelText('Batas baris'), { target: { value: '3' } })
  expect(onCommand.mock.calls).toEqual([
    [{ type: 'updateCaptions', captions: { fontFamily: '"Playfair Display", Georgia, serif' } }],
    [{ type: 'updateCaptions', captions: { wrap: { width: 0.88, lines: 3 } } }],
  ])
})

test('asset inspector edits transform and clip mute', async () => {
  const onCommand = vi.fn()
  render(
    <AssetInspector
      trackId="overlay-track"
      clip={{
        id: 'overlay-clip',
        assetId: 'asset-image',
        timelineStart: 0,
        sourceIn: 0,
        sourceOut: 5,
        muted: false,
        transform: { x: 0.2, y: 0.2, width: 0.6, height: 0.6 },
      }}
      onCommand={onCommand}
    />,
  )

  const x = screen.getByLabelText('Posisi X (%)')
  fireEvent.change(x, { target: { value: '30' } })
  fireEvent.blur(x)
  expect(onCommand).toHaveBeenCalledWith({
    type: 'updateVisualTransform',
    trackId: 'overlay-track',
    clipId: 'overlay-clip',
    transform: { x: 0.3, y: 0.2, width: 0.6, height: 0.6 },
  })

  await userEvent.click(screen.getByRole('checkbox', { name: 'Bisukan clip' }))
  expect(onCommand).toHaveBeenCalledWith({
    type: 'setClipMuted',
    trackId: 'overlay-track',
    clipId: 'overlay-clip',
    muted: true,
  })
})

test('selected transition inspector edits duration, type, and deletes it', async () => {
  const onCommand = vi.fn()
  const spec = makeSpecWithTransition('cross-dissolve')
  const transitionId = spec.timeline.transitions[0]!.id
  render(
    <TransitionInspector
      spec={spec}
      transitionId={transitionId}
      onCommand={onCommand}
    />,
  )

  fireEvent.change(screen.getByLabelText('Durasi transition'), {
    target: { value: '1.2' },
  })
  expect(onCommand).toHaveBeenCalledWith({
    type: 'updateTransition',
    transitionId,
    patch: { duration: 1.2 },
  })

  await userEvent.selectOptions(screen.getByLabelText('Tipe transition'), 'fade')
  expect(onCommand).toHaveBeenCalledWith({
    type: 'updateTransition',
    transitionId,
    patch: { type: 'fade' },
  })

  await userEvent.click(screen.getByRole('button', { name: 'Hapus transition' }))
  expect(onCommand).toHaveBeenCalledWith({
    type: 'deleteTransition',
    transitionId,
  })
})

test('timeline preview exposes one vertical canvas and transport controls', async () => {
  const onPlayingChange = vi.fn()
  const pause = vi
    .spyOn(HTMLMediaElement.prototype, 'pause')
    .mockImplementation(() => undefined)
  const load = vi
    .spyOn(HTMLMediaElement.prototype, 'load')
    .mockImplementation(() => undefined)
  const { unmount } = render(
    <TimelinePreview
      spec={makeEditorSpec()}
      assets={[candidateVideo]}
      words={[]}
      playhead={0}
      playing={false}
      onPlayheadChange={vi.fn()}
      onPlayingChange={onPlayingChange}
      onStall={vi.fn()}
    />,
  )

  expect(screen.getByLabelText('Preview video vertikal')).toHaveAttribute(
    'width',
    '1080',
  )
  await userEvent.click(screen.getByRole('button', { name: 'Putar preview' }))

  expect(onPlayingChange).toHaveBeenCalledWith(true)
  unmount()
  pause.mockRestore()
  load.mockRestore()
})

test('preview renders distinct image, video, and audio asset elements', () => {
  const source = makeEditorSpec()
  const audioTrack = source.timeline.tracks.find((track) => track.type === 'audio')!
  const spec = {
    ...source,
    timeline: {
      ...source.timeline,
      tracks: [
        ...source.timeline.tracks.map((track) =>
          track.id === audioTrack.id
            ? {
                ...track,
                clips: [{
                  ...track.clips[0]!,
                  id: 'sfx-clip',
                  assetId: 'sfx',
                  sourceOut: 2,
                }],
              }
            : track,
        ),
        {
          id: 'overlay-track',
          type: 'video' as const,
          name: 'Overlay',
          order: source.timeline.tracks.length,
          hidden: false,
          locked: false,
          clips: [{
            id: 'overlay-clip',
            assetId: 'overlay',
            timelineStart: 0,
            sourceIn: 0,
            sourceOut: 5,
            muted: false,
            transform: { x: 0.2, y: 0.2, width: 0.6, height: 0.6 },
          }],
        },
      ],
    },
  }
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined)

  render(
    <TimelinePreview
      spec={spec}
      assets={[candidateVideo, overlayImage, soundEffect]}
      words={[]}
      playhead={0}
      playing={false}
      onPlayheadChange={vi.fn()}
      onPlayingChange={vi.fn()}
      onStall={vi.fn()}
    />,
  )

  expect(screen.getByTestId('asset-media-candidate')).toHaveAttribute(
    'src',
    candidateVideo.url,
  )
  expect(screen.getByTestId('asset-media-overlay')).toHaveAttribute(
    'src',
    overlayImage.url,
  )
  expect(screen.getByTestId('asset-media-sfx')).toHaveAttribute(
    'src',
    soundEffect.url,
  )
})

test('errorBanner dirender di atas transport', () => {
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined)

  render(
    <TimelinePreview
      spec={makeEditorSpec()}
      assets={[candidateVideo]}
      words={[]}
      playhead={0}
      playing={false}
      onPlayheadChange={vi.fn()}
      onPlayingChange={vi.fn()}
      onStall={vi.fn()}
      errorBanner={<div role="alert">Ekspor gagal: codec hilang.</div>}
    />,
  )

  expect(screen.getByRole('alert')).toHaveTextContent('Ekspor gagal: codec hilang.')
})

test('identity churn pada assets saat playing tidak mem-pause media', async () => {
  const pauseSpy = vi
    .spyOn(HTMLMediaElement.prototype, 'pause')
    .mockImplementation(() => undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)

  const shared = {
    spec: makeEditorSpec(),
    words: [] as never[],
    playhead: 0,
    onPlayheadChange: vi.fn(),
    onStall: vi.fn(),
  }
  const { rerender } = render(
    <TimelinePreview
      {...shared}
      assets={[candidateVideo]}
      playing={false}
      onPlayingChange={vi.fn()}
    />,
  )
  pauseSpy.mockClear()

  rerender(
    <TimelinePreview
      {...shared}
      assets={[{ ...candidateVideo }]}
      playing={false}
      onPlayingChange={vi.fn()}
    />,
  )
  await new Promise((resolve) => setTimeout(resolve, 80))

  expect(pauseSpy).not.toHaveBeenCalled()
})

const candidateVideo: ResolvedMediaAsset = {
  id: 'asset-candidate',
  name: 'Candidate.mp4',
  mediaType: 'video',
  status: 'ready',
  url: '/candidate.mp4',
  bytes: 1_000,
  width: 1920,
  height: 1080,
  duration: 30,
  hasAudio: true,
  expiresAt: null,
  expiresSoon: false,
}

const overlayImage: ResolvedMediaAsset = {
  ...candidateVideo,
  id: 'overlay',
  name: 'Overlay.png',
  mediaType: 'image',
  url: '/overlay.png',
  width: 800,
  height: 600,
  duration: null,
  hasAudio: false,
}

const soundEffect: ResolvedMediaAsset = {
  ...candidateVideo,
  id: 'sfx',
  name: 'Pop.mp3',
  mediaType: 'audio',
  url: '/pop.mp3',
  width: null,
  height: null,
  duration: 2,
  hasAudio: true,
}
