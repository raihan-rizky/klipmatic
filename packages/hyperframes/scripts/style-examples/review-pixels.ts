export const REVIEW_TILE_SIZE = 144

export type FramePair = [number, number]

interface PairMeasure {
  frames: FramePair
  changedArea: number
  changedEdges: number
}

export interface StyleLimits {
  detail: number
  movingArea: number
  movingEdges: number
}

function colorDifference(a: Uint8ClampedArray, ai: number, b: Uint8ClampedArray, bi: number) {
  return Math.max(
    Math.abs(a[ai]! - b[bi]!),
    Math.abs(a[ai + 1]! - b[bi + 1]!),
    Math.abs(a[ai + 2]! - b[bi + 2]!),
  )
}

function inkEdges(frame: ImageData, excluded?: Uint8Array) {
  const { data, width, height } = frame
  const edges = new Uint8Array(width * height)
  let count = 0
  for (let y = 0; y < height - 2; y++) {
    for (let x = 0; x < width - 2; x++) {
      const index = y * width + x
      if (excluded?.[index]) continue
      const right = index + 2
      const below = index + 2 * width
      const horizontal = !excluded?.[right] && colorDifference(data, index * 4, data, right * 4) > 24
      const vertical = !excluded?.[below] && colorDifference(data, index * 4, data, below * 4) > 24
      if (horizontal || vertical) {
        edges[index] = 1
        count++
      }
    }
  }
  return { edges, area: count / edges.length }
}

function measurePair(a: ImageData, b: ImageData, aEdges: Uint8Array, bEdges: Uint8Array, excluded?: Uint8Array) {
  let pixels = 0
  let edges = 0
  for (let index = 0; index < aEdges.length; index++) {
    if (excluded?.[index]) continue
    if (colorDifference(a.data, index * 4, b.data, index * 4) > 18) pixels++
    if (aEdges[index] !== bEdges[index]) edges++
  }
  return { changedArea: pixels / aEdges.length, changedEdges: edges / aEdges.length }
}

function pairs(frames: readonly ImageData[], edges: Uint8Array[], excluded?: Uint8Array): PairMeasure[] {
  const measured: PairMeasure[] = []
  for (let first = 0; first < frames.length - 1; first++) {
    for (let last = first + 1; last < frames.length; last++) {
      measured.push({
        frames: [first + 1, last + 1],
        ...measurePair(frames[first]!, frames[last]!, edges[first]!, edges[last]!, excluded),
      })
    }
  }
  return measured
}

function median(values: number[]) {
  const ordered = [...values].sort((a, b) => a - b)
  return ordered[Math.floor(ordered.length / 2)] ?? 0
}

function clamp(value: number, minimum: number, maximum: number) {
  return Math.max(minimum, Math.min(maximum, value))
}

export function referenceLimits(staging: readonly ImageData[], action: readonly ImageData[], minimumMovingArea = 0): StyleLimits {
  const actionInk = action.map(frame => inkEdges(frame))
  const detail = median([...staging.map(frame => inkEdges(frame).area), ...actionInk.map(sample => sample.area)])
  const motion = pairs(action, actionInk.map(sample => sample.edges))
  return {
    detail: clamp(detail * .27, .006, .047),
    // A reference camera move can change the whole frame. The floor still
    // needs to admit a clearly moving part in a locked or tighter shot.
    movingArea: Math.max(minimumMovingArea, clamp(Math.max(...motion.map(pair => pair.changedArea)) * .18, .0018, .025)),
    movingEdges: clamp(Math.max(...motion.map(pair => pair.changedEdges)) * .16, .0005, .0075),
  }
}

export function reviewPixels(frames: readonly ImageData[], limits: StyleLimits, excluded?: Uint8Array) {
  const ink = frames.map(frame => inkEdges(frame, excluded))
  const detail = median(ink.map(sample => sample.area))
  if (detail < limits.detail) return { failure: 'sparse-shot' as const, movingPairs: [] }
  const movingPairs = pairs(frames, ink.map(sample => sample.edges), excluded)
    .filter(pair => pair.changedArea >= limits.movingArea && pair.changedEdges >= limits.movingEdges)
    .map(pair => pair.frames)
  if (!movingPairs.length) return { failure: 'still-shot' as const, movingPairs }
  return { movingPairs }
}
