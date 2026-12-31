import { isDeviceFrame, type ClipStyle, type ClipStyleFrame, type EditSpecV3, type TranscriptWord } from '@klipmatic/engine'

type TweenValues = Record<string, number | string | boolean>

export interface ClipMotionTimeline {
  to(target: object, settings: TweenValues, position: number): ClipMotionTimeline
  fromTo(target: object, start: TweenValues, end: TweenValues, position: number): ClipMotionTimeline
  seek(seconds: number, suppressEvents?: boolean): ClipMotionTimeline
  time(): number
  kill(): void
}

interface GsapTimelineFactory {
  timeline(options: { paused: true }): ClipMotionTimeline
}

function punchInRanges(style: ClipStyle, edit: EditSpecV3): { start: number; end: number }[] {
  if (!style.punchIn || (isDeviceFrame(style.frameId) && style.deviceFit === 'contain')) return []
  const primaryTrack = edit.timeline.tracks.find(track =>
    track.id === edit.timeline.primaryTrackId && !track.hidden,
  )
  return primaryTrack?.clips.map(clip => ({
    start: clip.timelineStart,
    end: clip.timelineStart + clip.sourceOut - clip.sourceIn,
  })) ?? []
}

export function clipStyleMotionKey(style: ClipStyle, edit: EditSpecV3, words: TranscriptWord[]): string {
  return JSON.stringify({
    output: edit.output,
    duration: edit.timeline.duration,
    look: style.lookId,
    lookMotion: style.lookMotion,
    cuts: style.lookId ? primaryCuts(edit) : undefined,
    preset: style.presetId,
    captionMotion: style.captionMotion,
    words: words.map(word => [word.start, word.end]),
    punchIns: punchInRanges(style, edit),
    hookDuration: style.hook ? style.hookDuration : 0,
    speaker: style.speaker.name ? [style.speaker.start, style.speaker.duration] : null,
  })
}

function primaryCuts(edit: EditSpecV3) {
  return edit.timeline.tracks.find(track => track.id === edit.timeline.primaryTrackId && !track.hidden)
    ?.clips.map(clip => clip.timelineStart) ?? []
}

function visualCues(edit: EditSpecV3, words: TranscriptWord[]) {
  const duration = edit.timeline.duration
  const cuts = new Set(primaryCuts(edit))
  const candidates = new Set(cuts)
  words.forEach((word, index) => {
    if (!index || word.start - words[index - 1]!.end >= .65) candidates.add(word.start)
  })
  const cues = [0]
  for (const next of [...candidates, duration].sort((a, b) => a - b)) {
    if (next <= 0 || next > duration) continue
    let previous = cues[cues.length - 1]!
    while (next - previous > 6) {
      previous += 4.5
      cues.push(previous)
    }
    if (next < duration && (cuts.has(next) || next - previous >= 1.5)) cues.push(next)
  }
  return cues
}

function beatAt(cues: number[], time: number, duration: number) {
  let start = 0
  let end = cues.length
  while (start + 1 < end) {
    const middle = Math.floor((start + end) / 2)
    if (cues[middle]! <= time) start = middle
    else end = middle
  }
  const elapsed = Math.max(0, time - cues[start]!)
  const length = (cues[start + 1] ?? duration) - cues[start]!
  return { index: start, elapsed, phase: Math.min(1, elapsed / Math.max(.001, length)) }
}

function addPunchIns(
  timeline: ClipMotionTimeline,
  zoom: { value: number },
  style: ClipStyle,
  edit: EditSpecV3,
  words: TranscriptWord[],
): void {
  const ranges = punchInRanges(style, edit)
  if (ranges.length === 0) return
  const amount = style.presetId === 'word-highlight' || style.presetId === 'karaoke-pop' ? 0.115 : style.presetId === 'word-wipe' ? 0.075 : 0.048
  let next = 0.35
  for (const word of words) {
    if (word.start < next) continue
    const span = ranges.find(range => word.start >= range.start && word.start < range.end)
    if (!span) continue
    const length = Math.min(word.end, span.end, word.start + 0.72) - word.start
    if (length < 0.14) continue
    const attack = Math.min(0.18, length * 0.34)
    timeline.fromTo(zoom, { value: 1 }, {
      value: 1 + amount, duration: attack, ease: 'power2.out', immediateRender: false,
    }, word.start)
    timeline.to(zoom, { value: 1, duration: length - attack, ease: 'power2.inOut' }, word.start + attack)
    next = word.start + (style.presetId === 'word-highlight' ? 5 : 7)
  }
}

export function createClipStyleMotion(
  gsap: GsapTimelineFactory,
  style: ClipStyle,
  edit: EditSpecV3,
  words: TranscriptWord[],
): { timeline: ClipMotionTimeline; readFrame: (time: number) => ClipStyleFrame } {
  const duration = edit.timeline.duration
  const timeline = gsap.timeline({ paused: true })
  const cues = style.lookId && style.lookMotion !== false ? visualCues(edit, words) : undefined
  const clock = { time: 0 }
  timeline.to(clock, { time: duration, duration, ease: 'none' }, 0)
  const zoom = { value: 1 }
  const hook = { opacity: 0, offset: 0.025, reveal: 0 }
  const speaker = { reveal: 0 }
  const captions = new Map<number, { reveal: number; emphasis: number }>()

  if (style.hook) {
    const end = Math.min(duration, style.hookDuration)
    const enter = Math.min(style.presetId === 'word-highlight' ? 0.62 : 0.36, end * 0.56)
    const exit = Math.min(0.24, end * 0.26)
    timeline.to(hook, { opacity: 1, offset: 0, reveal: 1, duration: enter, ease: 'power2.out' }, 0)
    timeline.to(hook, { opacity: 0, duration: exit, ease: 'power2.in' }, end - exit)
  }
  if (style.speaker.name && style.speaker.start < duration) {
    const length = Math.min(style.speaker.duration, duration - style.speaker.start)
    const inTime = Math.min(0.36, length * 0.45)
    const outTime = Math.min(0.22, length * 0.28)
    timeline.to(speaker, { reveal: 1, duration: inTime, ease: 'power2.out' }, style.speaker.start)
    timeline.to(speaker, { reveal: 0, duration: outTime, ease: 'power2.in' }, style.speaker.start + length - outTime)
  }
  if (style.presetId && style.captionMotion) {
    for (const word of words) {
      if (captions.has(word.start) || word.end <= word.start) continue
      const values = { reveal: style.presetId === 'word-highlight' ? 1 : 0, emphasis: 0 }
      captions.set(word.start, values)
      const length = word.end - word.start
      if (style.presetId === 'word-highlight') {
        timeline.to(values, { emphasis: 1, duration: Math.min(0.15, length), ease: 'power2.out' }, word.start)
      } else {
        const entry = style.presetId === 'word-wipe' ? 0.3 : style.presetId === 'karaoke-pop' ? 0.18 : 0.22
        timeline.to(values, { reveal: 1, duration: Math.min(entry, length), ease: 'power2.out' }, word.start)
      }
    }
  }
  addPunchIns(timeline, zoom, style, edit, words)

  return {
    timeline,
    readFrame: time => ({
      style,
      time,
      zoom: zoom.value,
      frameMotion: Math.sin(clock.time * Math.PI * 3.1),
      grainPhase: (Math.floor(clock.time * 20) % 10) / 10,
      hook,
      speaker,
      words: captions,
      ...(cues ? { beat: beatAt(cues, time, duration) } : {}),
    }),
  }
}
