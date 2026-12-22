export interface ReframeKeyframe {
  timeSec: number
  /** Horizontal crop center as a fraction of the full source width. */
  x: number
  cut?: boolean
}

export interface ReframePath {
  version: 1
  durationSec: number
  keyframes: ReframeKeyframe[]
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function normalizeReframePath(value: unknown): ReframePath | undefined {
  const { version, durationSec, keyframes: rawKeyframes } = record(value)
  if (version !== 1 || !finite(durationSec) || durationSec <= 0 ||
      !Array.isArray(rawKeyframes) || rawKeyframes.length === 0 || rawKeyframes.length > 240) {
    return undefined
  }

  const keyframes: ReframeKeyframe[] = []
  let previousTime = -Infinity
  for (const value of rawKeyframes) {
    const { timeSec, x, cut } = record(value)
    if (!finite(timeSec) || timeSec < 0 || timeSec > durationSec || timeSec <= previousTime ||
        !finite(x) || x < 0 || x > 1 || (cut !== undefined && typeof cut !== 'boolean')) {
      return undefined
    }
    keyframes.push({ timeSec, x, ...(cut ? { cut: true } : {}) })
    previousTime = timeSec
  }
  return { version, durationSec, keyframes }
}

export function sampleReframePath(path: ReframePath, sourceTime: number): number {
  const { keyframes } = path
  let start = 0
  let end = keyframes.length
  while (start < end) {
    const mid = (start + end) >>> 1
    if (keyframes[mid]!.timeSec <= sourceTime) start = mid + 1
    else end = mid
  }
  const before = keyframes[start - 1]
  const after = keyframes[start]
  if (!before) return keyframes[0]!.x
  if (!after || after.cut) return before.x
  const progress = (sourceTime - before.timeSec) / (after.timeSec - before.timeSec)
  return before.x + (after.x - before.x) * progress
}
