import type { TimelineClip, TransformKeyframe, VisualTransform } from './types'

export function sampleClipTransform(clip: TimelineClip, sourceTime: number): VisualTransform | undefined {
  const keys = clip.keyframes
  if (!keys?.length) return clip.transform
  const right = keys.findIndex(key => key.sourceTime >= sourceTime)
  if (right < 0) return keys[keys.length - 1]!.transform
  if (right === 0) return keys[0]!.transform
  const a = keys[right - 1]!, b = keys[right]!
  const t = (sourceTime - a.sourceTime) / (b.sourceTime - a.sourceTime)
  const lerp = (from: number, to: number) => from + (to - from) * t
  return {
    x: lerp(a.transform.x, b.transform.x), y: lerp(a.transform.y, b.transform.y),
    width: lerp(a.transform.width, b.transform.width), height: lerp(a.transform.height, b.transform.height),
  }
}

export function clipKeyTime(clip: TimelineClip, playhead: number, fps: number): number {
  const lastFrame = Math.max(0, Math.ceil((clip.sourceOut - clip.sourceIn) * fps - 1e-8) - 1)
  const frame = Math.max(0, Math.min(lastFrame, Math.round((playhead - clip.timelineStart) * fps)))
  return clip.sourceIn + frame / fps
}

export function updateTransformKey(clip: TimelineClip, sourceTime: number, fps: number, transform?: VisualTransform): TimelineClip {
  const time = Math.max(clip.sourceIn, Math.min(sourceTime, clip.sourceOut))
  const keys: TransformKeyframe[] = (clip.keyframes ?? []).filter(key => Math.abs(key.sourceTime - time) > .5 / fps)
  if (transform) keys.push({ sourceTime: time, transform })
  if (!keys.length) return { ...clip, keyframes: undefined, transform: sampleClipTransform(clip, time) }
  return { ...clip, keyframes: keys.sort((a, b) => a.sourceTime - b.sourceTime) }
}
