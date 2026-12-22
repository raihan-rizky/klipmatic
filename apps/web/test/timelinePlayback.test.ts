import { expect, test, vi } from 'vitest'
import type { EditSpecV3 } from '@klipmatic/engine'
import {
  createTimelinePlaybackController,
  type PlaybackMedia,
} from '@/components/editor/timelinePlayback'
import { editorContext, makeEditorSpec } from './editorFixtures'

function makeCutSpec(): EditSpecV3 {
  const spec = makeEditorSpec()
  return {
    ...spec,
    timeline: {
      ...spec.timeline,
      tracks: spec.timeline.tracks.map((track) =>
        track.id === spec.timeline.primaryTrackId
          ? {
              ...track,
              clips: [
                { ...track.clips[0]!, id: 'left', sourceOut: 10 },
                {
                  ...track.clips[0]!,
                  id: 'right',
                  timelineStart: 10,
                  sourceIn: 20,
                  sourceOut: 30,
                },
              ],
            }
          : track,
      ),
    },
  }
}

function makeTransitionSpec(): EditSpecV3 {
  const source = makeCutSpec()
  return {
    ...source,
    timeline: {
      ...source.timeline,
      transitions: [{
        id: 'transition-1',
        type: 'cross-dissolve',
        duration: 0.5,
        target: {
          kind: 'between-clips',
          trackId: source.timeline.primaryTrackId,
          fromClipId: 'left',
          toClipId: 'right',
        },
      }],
    },
  }
}

function fakeMediaElement(fails = false): PlaybackMedia {
  return {
    currentTime: 0,
    paused: true,
    muted: false,
    play: vi.fn(async () => {
      if (fails) throw new Error('stalled')
    }),
    pause: vi.fn(),
  }
}

test('seeks to the next source range when playhead crosses a cut', async () => {
  const media = fakeMediaElement()
  const controller = createTimelinePlaybackController({
    spec: makeCutSpec(),
    mediaForClip: (item) =>
      item.trackType === 'video' ? media : fakeMediaElement(),
    onTime: vi.fn(),
    onFrame: vi.fn(),
    onStall: vi.fn(),
  })

  await controller.seek(9.9)
  await controller.seek(10)

  expect(media.currentTime).toBe(20)
})

test('stalls pause transport without mutating the spec', async () => {
  const spec = makeEditorSpec()
  const original = structuredClone(spec)
  const onStall = vi.fn()
  const media = fakeMediaElement(true)
  const controller = createTimelinePlaybackController({
    spec,
    mediaForClip: () => media,
    onTime: vi.fn(),
    onFrame: vi.fn(),
    onStall,
  })

  await expect(controller.play()).rejects.toThrow('stalled')

  expect(media.pause).toHaveBeenCalled()
  expect(onStall).toHaveBeenCalledWith('Video berhenti merespons.')
  expect(spec).toEqual(original)
})

test('playback keeps a muted linked audio clip silent', async () => {
  const source = makeEditorSpec()
  const spec: EditSpecV3 = {
    ...source,
    timeline: {
      ...source.timeline,
      tracks: source.timeline.tracks.map((track) =>
        track.type === 'audio'
          ? {
              ...track,
              clips: track.clips.map((clip) => ({ ...clip, muted: true })),
            }
          : track,
      ),
    },
  }
  const visual = fakeMediaElement()
  const linkedAudio = fakeMediaElement()
  const controller = createTimelinePlaybackController({
    spec,
    mediaForClip: (item) => item.trackType === 'audio' ? linkedAudio : visual,
    onTime: vi.fn(),
    onFrame: vi.fn(),
    onStall: vi.fn(),
  })

  await controller.play()

  expect(linkedAudio.muted).toBe(true)
  expect(linkedAudio.pause).toHaveBeenCalled()
  expect(linkedAudio.play).not.toHaveBeenCalled()
  expect(visual.play).toHaveBeenCalled()
  controller.dispose()
})

test('preview requests both split clips at transition midpoint', async () => {
  const media = new Map<string, PlaybackMedia>()
  const mediaForClip = vi.fn((item: { clipId: string }) => {
    const existing = media.get(item.clipId)
    if (existing) return existing
    const created = fakeMediaElement()
    media.set(item.clipId, created)
    return created
  })
  const controller = createTimelinePlaybackController({
    spec: makeTransitionSpec(),
    context: editorContext,
    mediaForClip,
    onTime: vi.fn(),
    onFrame: vi.fn(),
    onStall: vi.fn(),
  })

  await controller.seek(10)

  expect(mediaForClip).toHaveBeenCalledWith(expect.objectContaining({ clipId: 'left' }))
  expect(mediaForClip).toHaveBeenCalledWith(expect.objectContaining({ clipId: 'right' }))
})

function bufferedMedia() {
  const events = new EventTarget()
  let seconds = 0
  let paused = true
  const seek = vi.fn((value: number) => { seconds = value })
  return {
    get currentTime() { return seconds },
    set currentTime(value: number) { seek(value) },
    get paused() { return paused },
    muted: false,
    readyState: 4,
    play: vi.fn(async () => { paused = false }),
    pause: vi.fn(() => { paused = true }),
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatch: (event: string) => events.dispatchEvent(new Event(event)),
    setClock: (value: number) => { seconds = value },
    seek,
  }
}

function playbackHarness(video = bufferedMedia(), audio = bufferedMedia()) {
  let nextFrame: FrameRequestCallback | undefined
  let milliseconds = 0
  const onStateChange = vi.fn()
  const onTime = vi.fn()
  const onFrame = vi.fn()
  const onStall = vi.fn()
  const onEnded = vi.fn()
  const controller = createTimelinePlaybackController({
    spec: makeEditorSpec(),
    mediaForClip: (item) => item.trackType === 'video' ? video : audio,
    onTime,
    onFrame,
    onStateChange,
    onStall,
    onEnded,
    now: () => milliseconds,
    requestFrame: (callback) => { nextFrame = callback; return 1 },
    cancelFrame: () => { nextFrame = undefined },
  })
  return {
    controller, video, audio, onStateChange, onTime, onFrame, onStall, onEnded,
    async tick(elapsedMs: number) {
      milliseconds += elapsedMs
      const callback = nextFrame
      nextFrame = undefined
      callback?.(milliseconds)
      await Promise.resolve()
    },
  }
}

function pendingPlay() {
  let reject!: (reason: unknown) => void
  const promise = new Promise<void>((_, cancel) => { reject = cancel })
  return { promise, reject }
}

test('pausing during play ignores the canceled media request and can resume', async () => {
  const { controller, video, audio, onStall, onStateChange } = playbackHarness()
  const pending = pendingPlay()
  video.play.mockReturnValueOnce(pending.promise)
  const starting = controller.play()

  controller.pause()
  pending.reject(new DOMException('The play request was interrupted by pause', 'AbortError'))
  await expect(starting).resolves.toBeUndefined()

  expect(audio.paused).toBe(true)
  expect(onStall).not.toHaveBeenCalled()
  expect(onStateChange).toHaveBeenLastCalledWith('paused')
  await controller.play()
  expect(onStateChange).toHaveBeenLastCalledWith('playing')
  controller.dispose()
})

test('the latest scrub keeps Play intent after an older play promise rejects', async () => {
  const { controller, video, audio, onTime, onStall, onStateChange } = playbackHarness()
  const pending = pendingPlay()
  video.play.mockReturnValueOnce(pending.promise)
  const starting = controller.play()

  await Promise.all([controller.seek(3), controller.seek(6), controller.seek(8)])
  pending.reject(new DOMException('The play request was interrupted by a seek', 'AbortError'))
  await starting

  expect(video.seek.mock.calls).toEqual([[8]])
  expect(audio.currentTime).toBe(8)
  expect(onTime).toHaveBeenLastCalledWith(8)
  expect(onStateChange).toHaveBeenLastCalledWith('playing')
  expect(onStall).not.toHaveBeenCalled()
  controller.dispose()
})

test('buffering keeps the last frame and pauses every aligned source until ready', async () => {
  const { controller, video, audio, onTime, onFrame, onStateChange, tick } = playbackHarness()
  await controller.play()
  video.setClock(0.5)
  audio.setClock(0.56)
  await tick(500)
  const painted = onFrame.mock.calls.length

  video.readyState = 2
  video.dispatch('waiting')
  expect(onStateChange).toHaveBeenLastCalledWith('buffering')
  expect(video.paused).toBe(true)
  expect(audio.paused).toBe(true)
  await tick(2000)
  expect(onTime).toHaveBeenLastCalledWith(0.5)
  expect(onFrame).toHaveBeenCalledTimes(painted)

  video.readyState = 4
  video.dispatch('canplay')
  await tick(0)
  expect(audio.currentTime).toBe(0.5)
  expect(onTime).toHaveBeenLastCalledWith(0.5)
  expect(onStateChange).toHaveBeenLastCalledWith('playing')
  controller.dispose()
})

test('pausing while buffered prevents a later canplay event from restarting audio', async () => {
  const { controller, video, audio, onStateChange, tick } = playbackHarness()
  await controller.play()
  audio.readyState = 2
  audio.dispatch('waiting')
  expect(video.paused).toBe(true)

  controller.pause()
  audio.readyState = 4
  audio.dispatch('canplay')
  await tick(1000)
  expect(onStateChange).toHaveBeenLastCalledWith('paused')
  expect(audio.play).toHaveBeenCalledOnce()
  controller.dispose()
})

test('returning to a backgrounded tab resumes from its last painted time', async () => {
  const document = Object.assign(new EventTarget(), { hidden: false })
  vi.stubGlobal('document', document)
  const { controller, video, audio, onTime, onStateChange, tick } = playbackHarness()
  try {
    await controller.play()
    video.setClock(0.5)
    audio.setClock(0.5)
    await tick(500)

    document.hidden = true
    document.dispatchEvent(new Event('visibilitychange'))
    await tick(2000)
    expect(audio.paused).toBe(true)
    expect(onTime).toHaveBeenLastCalledWith(0.5)

    document.hidden = false
    document.dispatchEvent(new Event('visibilitychange'))
    await tick(0)
    expect(onStateChange).toHaveBeenLastCalledWith('playing')
    expect(onTime).toHaveBeenLastCalledWith(0.5)
  } finally {
    controller.dispose()
    vi.unstubAllGlobals()
  }
})

test('decoded frame timestamps drive the timeline without seeking the primary video', async () => {
  let decodedFrame: VideoFrameRequestCallback | undefined
  const video = Object.assign(bufferedMedia(), {
    requestVideoFrameCallback: vi.fn((callback: VideoFrameRequestCallback) => { decodedFrame = callback; return 2 }),
    cancelVideoFrameCallback: vi.fn(),
  })
  const { controller, audio, onTime, tick } = playbackHarness(video)
  await controller.play()
  video.setClock(0.525)
  audio.setClock(0.5)
  await tick(33)
  decodedFrame?.(33, { mediaTime: 0.5 } as VideoFrameCallbackMetadata)

  expect(onTime).toHaveBeenLastCalledWith(0.5)
  expect(video.seek).not.toHaveBeenCalled()

  video.setClock(0.7)
  audio.setClock(0.7)
  await tick(150)
  expect(onTime).toHaveBeenLastCalledWith(0.7)
  expect(video.seek).not.toHaveBeenCalled()
  controller.dispose()
})

test('replay restarts from the beginning after the source clock reaches the end', async () => {
  const { controller, video, onEnded, onTime, tick } = playbackHarness()
  await controller.play()
  video.setClock(30)
  await tick(1000)
  expect(onEnded).toHaveBeenCalledOnce()
  expect(onTime).toHaveBeenLastCalledWith(30)

  await controller.play()
  expect(onTime).toHaveBeenLastCalledWith(0)
  expect(video.currentTime).toBe(0)
  controller.dispose()
})
