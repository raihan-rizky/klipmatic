import {
  mapOutputTime,
  transitionWindow,
  type ActiveTimelineItem,
  type EditSpecV3,
  type TimelineContext,
} from '@klipmatic/engine'

export interface PlaybackMedia {
  currentTime: number
  readonly paused: boolean
  muted: boolean
  readonly readyState?: number
  readonly seeking?: boolean
  readonly ended?: boolean
  readonly error?: MediaError | null
  preload?: string
  play(): Promise<void>
  pause(): void
  addEventListener?(event: string, listener: EventListener): void
  removeEventListener?(event: string, listener: EventListener): void
  requestVideoFrameCallback?(callback: VideoFrameRequestCallback): number
  cancelVideoFrameCallback?(handle: number): void
}

export type TimelinePlaybackState =
  | 'paused'
  | 'starting'
  | 'playing'
  | 'buffering'
  | 'seeking'
  | 'failed'

export interface TimelinePlaybackController {
  play(): Promise<void>
  pause(): void
  seek(outputTime: number): Promise<void>
  dispose(): void
}

type PlaybackOptions = {
  spec: EditSpecV3
  context?: TimelineContext
  prepareFrame?: (active: ActiveTimelineItem[], playing: boolean) => Promise<void>
  mediaForClip: (item: ActiveTimelineItem) => PlaybackMedia | null
  onTime: (outputTime: number) => void
  onFrame: (active: ActiveTimelineItem[]) => void
  onStall: (message: string) => void
  onStateChange?: (state: TimelinePlaybackState) => void
  onEnded?: () => void
  playbackEnd?: () => number | undefined
  now?: () => number
  requestFrame?: (callback: FrameRequestCallback) => number
  cancelFrame?: (handle: number) => void
}

const CURRENT_DATA = 2
const FUTURE_DATA = 3
const SEEK_TOLERANCE_SECONDS = 0.00001
const RESUME_TOLERANCE_SECONDS = 0.025
const DRIFT_TOLERANCE_SECONDS = 0.08
const DRIFT_CONFIRM_MS = 300
const VIDEO_FRAME_FALLBACK_MS = 120
const PRELOAD_LEAD_SECONDS = 0.75

function defaultRequestFrame(callback: FrameRequestCallback): number {
  if (typeof requestAnimationFrame === 'function') return requestAnimationFrame(callback)
  return setTimeout(() => callback(performance.now()), 16) as unknown as number
}

function defaultCancelFrame(handle: number): void {
  if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(handle)
  else clearTimeout(handle)
}

function needsData(media: PlaybackMedia, playing: boolean): boolean {
  return Boolean(
    media.seeking ||
    (media.readyState !== undefined && media.readyState < (playing && !media.ended ? FUTURE_DATA : CURRENT_DATA)),
  )
}

function isMutedAudio(item: ActiveTimelineItem): boolean {
  return item.trackType === 'audio' && item.muted
}

export function createTimelinePlaybackController({
  spec,
  context,
  mediaForClip,
  prepareFrame,
  onTime,
  onFrame,
  onStall,
  onStateChange,
  onEnded,
  playbackEnd,
  now = () => performance.now(),
  requestFrame = defaultRequestFrame,
  cancelFrame = defaultCancelFrame,
}: PlaybackOptions): TimelinePlaybackController {
  const duration = spec.timeline.duration
  const boundaries = [...new Set([
    ...spec.timeline.tracks.flatMap((track) => track.hidden || track.type === 'caption' ? [] :
      track.clips.flatMap((clip) => [clip.timelineStart, clip.timelineStart + (clip.sourceOut - clip.sourceIn)])),
    ...spec.timeline.transitions.flatMap((transition) => {
      const window = transitionWindow(transition, spec)
      return window ? [window.start, window.end] : []
    }),
  ])].sort((left, right) => left - right)
  const listeners = new Map<PlaybackMedia, () => void>()
  const driftSince = new Map<PlaybackMedia, number>()
  let activeMedia = new Map<PlaybackMedia, ActiveTimelineItem>()
  let state: TimelinePlaybackState = 'paused'
  let wantsPlay = false
  let disposed = false
  let tabSuspended = typeof document !== 'undefined' && document.hidden
  let generation = 0
  let outputTime = 0
  let targetTime = 0
  let requestedSeek: number | null = null
  let warmedBoundary: number | undefined
  let anchor = { time: 0, at: 0 }
  let cancelPendingFrame: (() => void) | undefined

  function setState(next: TimelinePlaybackState): void {
    if (state === next) return
    state = next
    onStateChange?.(next)
  }

  function interrupt(pauseMedia: boolean): number {
    generation++
    cancelPendingFrame?.()
    cancelPendingFrame = undefined
    if (pauseMedia) {
      driftSince.clear()
      for (const media of activeMedia.keys()) {
        media.muted = true
        media.pause()
      }
    }
    return generation
  }

  function reportFailure(error: unknown): void {
    wantsPlay = false
    interrupt(true)
    setState('failed')
    onStall(error instanceof Error && error.message.startsWith('Generated scene:') ?
      error.message : 'Video berhenti merespons.')
  }

  function requiredMedia(playing: boolean): PlaybackMedia[] {
    return Array.from(activeMedia).flatMap(([media, item]) =>
      isMutedAudio(item) || (!playing && item.trackType === 'audio') ? [] : [media],
    )
  }

  function waitForData(time: number): void {
    targetTime = time
    interrupt(wantsPlay)
    setState(wantsPlay && requestedSeek === null ? 'buffering' : 'seeking')
  }

  function watch(media: PlaybackMedia): void {
    if (listeners.has(media)) return

    const ready = () => {
      if (disposed || (wantsPlay && tabSuspended) || !activeMedia.has(media) ||
        (state !== 'buffering' && state !== 'seeking')) return
      if (requiredMedia(wantsPlay).some((item) => needsData(item, wantsPlay))) return
      const request = interrupt(false)
      void update(targetTime, request, wantsPlay ? 'resume' : 'keep').catch(() => undefined)
    }
    const waiting = () => {
      if (!wantsPlay || (state !== 'playing' && state !== 'starting')) return
      if (!requiredMedia(true).includes(media) || !needsData(media, true)) return
      waitForData(state === 'playing' ? outputTime : targetTime)
    }
    const failed = () => {
      if (requiredMedia(wantsPlay).includes(media)) reportFailure(media.error)
    }
    const events = {
      loadeddata: ready, canplay: ready, seeked: ready,
      waiting, error: failed,
    }
    for (const [event, listener] of Object.entries(events)) media.addEventListener?.(event, listener)
    listeners.set(media, () => {
      for (const [event, listener] of Object.entries(events)) media.removeEventListener?.(event, listener)
    })
  }

  function preload(media: PlaybackMedia): void {
    if (media.preload === 'none') media.preload = 'auto'
  }

  function primeNextRange(time: number): void {
    const next = boundaries.find((boundary) => boundary > time + SEEK_TOLERANCE_SECONDS)
    if (next === undefined || next === warmedBoundary || next >= duration || next - time > PRELOAD_LEAD_SECONDS) return
    warmedBoundary = next
    for (const item of mapOutputTime(spec, next, context)) {
      if (item.trackType === 'caption' || isMutedAudio(item)) continue
      const media = mediaForClip(item)
      if (!media || activeMedia.has(media)) continue
      preload(media)
      // Media may not have a seekable range until metadata arrives.
      try { media.currentTime = item.sourceTime } catch { /* Align on entry. */ }
    }
  }

  function clock() {
    const primary = Array.from(activeMedia).filter(([, item]) =>
      item.trackId === spec.timeline.primaryTrackId && item.trackType === 'video',
    )
    if (primary.length !== 1) return
    const [media, item] = primary[0]!
    if (!item.transitionParticipant && !media.ended && media.readyState !== undefined) {
      return { media, offset: item.outputTime - item.sourceTime }
    }
  }

  function scheduleFrame(): void {
    if (disposed || state !== 'playing' || cancelPendingFrame) return
    const source = clock()
    const request = generation
    const scheduledAt = now()
    let animationHandle: number | undefined
    let videoHandle: number | undefined
    const cancel = () => {
      if (animationHandle !== undefined) cancelFrame(animationHandle)
      if (videoHandle !== undefined) source?.media.cancelVideoFrameCallback?.(videoHandle)
    }

    const advance = (decodedTime?: number) => {
      if (disposed || request !== generation || cancelPendingFrame !== cancel) return
      cancel()
      cancelPendingFrame = undefined
      if (requiredMedia(true).some((media) => needsData(media, true))) {
        waitForData(outputTime)
        return
      }

      const measuredTime = source && !source.media.ended
        ? (decodedTime ?? source.media.currentTime) + source.offset
        : anchor.time + (now() - anchor.at) / 1000
      const boundary = boundaries.find((value) => value > outputTime + SEEK_TOLERANCE_SECONDS)
      const end = Math.min(duration, playbackEnd?.() ?? duration)
      const next = Math.min(end, boundary ?? duration, Math.max(outputTime, measuredTime))
      if (next >= end) {
        wantsPlay = false
        interrupt(true)
        outputTime = targetTime = end
        requestedSeek = null
        onTime(end)
        setState('paused')
        onEnded?.()
        if (end < duration) void update(end, generation, 'seek').catch(() => undefined)
        return
      }
      void update(next, request, 'advance').catch(() => undefined)
    }

    cancelPendingFrame = cancel
    videoHandle = source?.media.requestVideoFrameCallback?.((_, frame) => advance(frame.mediaTime))
    function animationFrame(): void {
      if (cancelPendingFrame !== cancel) return
      if (videoHandle === undefined || source?.media.ended || now() - scheduledAt >= VIDEO_FRAME_FALLBACK_MS) {
        advance()
      } else {
        animationHandle = requestFrame(animationFrame)
      }
    }
    animationHandle = requestFrame(animationFrame)
  }

  async function update(time: number, request: number, mode: 'seek' | 'resume' | 'keep' | 'advance'): Promise<void> {
    const current = () => !disposed && request === generation

    if (mode === 'seek') await Promise.resolve()
    if (!current()) return
    targetTime = time
    const lastFrame = Math.max(0, duration - 1 / spec.output.frameRate)
    const items = mapOutputTime(spec, time === duration ? lastFrame : time, context)
    try {
      if (prepareFrame) await prepareFrame(items, wantsPlay)
      if (!current()) return

      const previous = activeMedia
      const next = new Map<PlaybackMedia, ActiveTimelineItem>()
      for (const item of items) {
        if (item.trackType === 'caption') continue
        const media = mediaForClip(item)
        if (media) next.set(media, item)
      }
      activeMedia = next

      for (const media of previous.keys()) {
        if (next.has(media)) continue
        media.muted = true
        media.pause()
        driftSince.delete(media)
      }
      const primary = clock()?.media
      for (const [media, item] of next) {
        watch(media)
        if (!isMutedAudio(item)) preload(media)
        const muted = !wantsPlay || item.trackType !== 'audio' || item.muted
        if (media.muted !== muted) media.muted = muted
        if (isMutedAudio(item)) media.pause()
        const difference = Math.abs(media.currentTime - item.sourceTime)
        const entering = previous.get(media)?.clipId !== item.clipId
        const position = mode === 'seek' || entering ||
          (mode === 'resume' && difference > RESUME_TOLERANCE_SECONDS)
        if (position && difference > SEEK_TOLERANCE_SECONDS) {
          media.currentTime = item.sourceTime
          driftSince.delete(media)
          continue
        }
        if (mode !== 'advance' || media === primary || media.ended || isMutedAudio(item) ||
          difference <= DRIFT_TOLERANCE_SECONDS) {
          driftSince.delete(media)
          continue
        }
        const since = driftSince.get(media) ?? now()
        driftSince.set(media, since)
        if (now() - since >= DRIFT_CONFIRM_MS) {
          media.currentTime = item.sourceTime
          driftSince.delete(media)
        }
      }

      const required = requiredMedia(wantsPlay)
      const failure = required.find((media) => media.error)?.error
      if (failure) throw failure
      if ((wantsPlay && tabSuspended) || required.some((media) => needsData(media, wantsPlay))) {
        waitForData(time)
        return
      }

      if (wantsPlay) {
        const paused = required.filter((media) => media.paused && !media.ended)
        if (paused.length) {
          setState('starting')
          await Promise.all(paused.map((media) => media.play()))
        }
      }
      if (!current()) return
      if (required.some((media) => needsData(media, wantsPlay))) {
        waitForData(time)
        return
      }

      outputTime = time
      requestedSeek = null
      anchor = { time, at: now() }
      onTime(time)
      onFrame(items)
      setState(wantsPlay ? 'playing' : 'paused')
      if (wantsPlay) {
        primeNextRange(time)
        scheduleFrame()
      }
    } catch (error) {
      if (!current()) return
      reportFailure(error)
      throw error
    }
  }

  function onVisibilityChange(): void {
    if (tabSuspended === document.hidden) return
    tabSuspended = document.hidden
    if (!wantsPlay) return
    if (tabSuspended) {
      waitForData(requestedSeek ?? outputTime)
    } else {
      void update(targetTime, interrupt(false), 'resume').catch(() => undefined)
    }
  }

  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibilityChange)

  return {
    play() {
      if (disposed || wantsPlay) return Promise.resolve()
      wantsPlay = true
      setState('starting')
      return update(targetTime >= duration ? 0 : targetTime, interrupt(false), 'resume')
    },
    pause() {
      if (disposed || !wantsPlay) return
      wantsPlay = false
      const pendingTarget = requestedSeek ?? outputTime
      const request = interrupt(true)
      setState('paused')
      void update(pendingTarget, request, requestedSeek === null ? 'keep' : 'seek').catch(() => undefined)
    },
    seek(time) {
      if (disposed) return Promise.resolve()
      targetTime = Math.max(0, Math.min(time, duration))
      requestedSeek = targetTime
      warmedBoundary = undefined
      const request = interrupt(true)
      setState('seeking')
      onTime(targetTime)
      return update(targetTime, request, 'seek')
    },
    dispose() {
      disposed = true
      wantsPlay = false
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibilityChange)
      interrupt(true)
      for (const release of listeners.values()) release()
      listeners.clear()
      activeMedia.clear()
    },
  }
}
