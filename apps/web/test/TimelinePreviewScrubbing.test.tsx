// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { mapOutputTime } from '@klipmatic/engine'
import { TimelinePreview } from '@/components/editor/TimelinePreview'
import type { createTimelinePlaybackController } from '@/components/editor/timelinePlayback'
import { editorContext, makeEditorSpec } from './editorFixtures'
import type { ResolvedMediaAsset } from '@/lib/clipTypes'

const seek = vi.hoisted(() => vi.fn(async () => undefined))
type TimelinePlaybackOptions = Parameters<typeof createTimelinePlaybackController>[0]
const mounted = vi.hoisted(() => ({ playback: undefined as TimelinePlaybackOptions | undefined }))

vi.mock('@/components/editor/timelinePlayback', () => ({
  createTimelinePlaybackController: (options: TimelinePlaybackOptions) => {
    mounted.playback = options
    return { play: vi.fn(async () => undefined), pause: vi.fn(), seek, dispose: vi.fn() }
  },
}))

afterEach(() => {
  cleanup()
  seek.mockClear()
  mounted.playback = undefined
  vi.restoreAllMocks()
  vi.useRealTimers()
})

test('scrubbing seeks playback controller ke playhead yang dipilih', () => {
  const candidate: ResolvedMediaAsset = {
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
  render(
    <TimelinePreview
      spec={makeEditorSpec()}
      assets={[candidate]}
      words={[]}
      playhead={0}
      playing={false}
      onPlayheadChange={vi.fn()}
      onPlayingChange={vi.fn()}
      onStall={vi.fn()}
    />,
  )
  seek.mockClear()

  fireEvent.change(screen.getByLabelText('Posisi playhead'), {
    target: { value: '8' },
  })

  expect(seek).toHaveBeenCalledWith(8)
})

test('redraws a decoded scrub while an image overlay is still loading', () => {
  vi.useFakeTimers()
  const drawImage = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    save: vi.fn(), restore: vi.fn(), fillRect: vi.fn(), drawImage,
  } as unknown as CanvasRenderingContext2D)
  const target = { ...editorContext.assets['asset-candidate']!, name: 'Candidate.mp4',
    status: 'ready' as const, url: '/candidate.mp4', bytes: 1000, expiresAt: null, expiresSoon: false }
  const sticker: ResolvedMediaAsset = {
    ...target,
    id: 'sticker',
    mediaType: 'image',
    url: '/sticker.png',
    hasAudio: false,
    duration: null,
  }
  const source = makeEditorSpec()
  const spec = {
    ...source,
    timeline: {
      ...source.timeline,
      tracks: [...source.timeline.tracks, {
        type: 'video' as const,
        id: 'overlay',
        name: 'Overlay',
        order: 10,
        hidden: false,
        locked: false,
        clips: [{ id: 'sticker-clip', assetId: sticker.id, timelineStart: 0, sourceIn: 0, sourceOut: 15, muted: false }],
      }],
    },
  }
  render(<TimelinePreview
    spec={spec} assets={[target, sticker]} words={[]} playhead={0} playing={false}
    onPlayheadChange={vi.fn()} onPlayingChange={vi.fn()} onStall={vi.fn()}
  />)
  const video = screen.getAllByTestId('asset-media-candidate').find(media => media instanceof HTMLVideoElement)!
  Object.defineProperties(video, {
    readyState: { configurable: true, value: HTMLMediaElement.HAVE_METADATA },
    videoWidth: { value: 1920 }, videoHeight: { value: 1080 },
  })
  act(() => {
    mounted.playback!.onTime(8)
    mounted.playback!.onFrame(mapOutputTime(spec, 8, editorContext))
    vi.advanceTimersByTime(40)
  })
  expect(drawImage).not.toHaveBeenCalled()
  Object.defineProperty(video, 'readyState', { value: HTMLMediaElement.HAVE_CURRENT_DATA })
  seek.mockClear()
  fireEvent.loadedData(video)
  fireEvent.seeked(video)
  act(() => vi.advanceTimersByTime(40))
  expect(drawImage).toHaveBeenCalledOnce()
  expect(seek).not.toHaveBeenCalled()
})

test('paints an empty output frame when scrubbing across a timeline gap', () => {
  vi.useFakeTimers()
  const fillRect = vi.fn()
  const drawImage = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    save: vi.fn(), restore: vi.fn(), fillRect, drawImage,
  } as unknown as CanvasRenderingContext2D)
  const source = makeEditorSpec()
  const spec = { ...source, timeline: {
    ...source.timeline,
    duration: 33,
    tracks: source.timeline.tracks.map(track => ({
      ...track, clips: track.clips.map(clip => ({ ...clip, timelineStart: 3 })),
    })),
  } }
  render(<TimelinePreview
    spec={spec} assets={[]} words={[]} playhead={0} playing={false}
    onPlayheadChange={vi.fn()} onPlayingChange={vi.fn()} onStall={vi.fn()}
  />)
  fillRect.mockClear()
  act(() => {
    mounted.playback!.onTime(1)
    mounted.playback!.onFrame(mapOutputTime(spec, 1, editorContext))
    vi.advanceTimersByTime(40)
  })
  expect(fillRect).toHaveBeenCalledWith(0, 0, spec.output.width, spec.output.height)
  expect(drawImage).not.toHaveBeenCalled()

  fillRect.mockClear()
  act(() => {
    mounted.playback!.onTime(spec.timeline.duration)
    mounted.playback!.onFrame(mapOutputTime(spec, spec.timeline.duration, editorContext))
    vi.advanceTimersByTime(40)
  })
  expect(fillRect).not.toHaveBeenCalled()
})
