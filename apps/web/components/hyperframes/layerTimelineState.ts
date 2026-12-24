import { findSceneCuts } from '../../../../packages/hyperframes/src/scene-transitions'
import type { LayerSceneDto, LayerSuggestion } from '@/lib/hyperframes/layers'
import { makeLayer, type Composition, type Layer, type LayerGroup, type SoundLayer } from '../../../../packages/hyperframes/src/layers'

export const layerStarterDragType = 'application/x-klipmatic-layer-starter'
export const transitionStarterDragType = 'application/x-klipmatic-transition-starter'

export function nearestStarterCut(frames: readonly number[], frame: number) {
  return frames.reduce<number | undefined>((nearest, cut) =>
    nearest === undefined || Math.abs(cut - frame) < Math.abs(nearest - frame) ? cut : nearest, undefined)
}

export type WaitingLayer = LayerSceneDto['pending'][number]
export type TrimEdge = 'start' | 'end'
export type LayerTrim = { id: string; edge: TrimEdge; frame: number }
export type LayerTimingChange = { id: string; start: number; end: number }
export type TimelineGestureKind = 'move' | TrimEdge
type SnapCandidate = { frame: number; playhead: boolean; cut?: boolean }

export interface TimelineGesture {
  id: string
  kind: TimelineGestureKind
  originals: readonly LayerTimingChange[]
  total: number
  pixelsPerFrame: number
  snap: boolean
  snapFrames: readonly SnapCandidate[]
  minDelta: number
  maxDelta: number
  movable: boolean
}

export type TimelineTimingPreview = { ranges: LayerTimingChange[]; snappedFrame: number | null }

type Row =
  | { type: 'layer'; item: Layer; nested: boolean }
  | { type: 'group'; item: LayerGroup; nested: false }
  | { type: 'pending'; item: WaitingLayer; nested: boolean }

export function timelineRows(scene: Composition, pending: WaitingLayer[], expanded: ReadonlySet<string>): Row[] {
  const ready = new Set(scene.layers.map(layer => layer.id))
  const groups = new Map(scene.groups.map(group => [group.id, group]))
  const stacked: Array<Layer | WaitingLayer> = [...scene.layers]
  for (const slot of pending) {
    if (ready.has(slot.id) || (slot.groupId && !groups.has(slot.groupId))) continue
    const index = stacked.findIndex(item => slot.before?.includes(item.id))
    stacked.splice(index < 0 ? stacked.length : index, 0, slot)
  }

  const rows: Row[] = []
  const handled = new Set<string>()
  const addRow = (item: Layer | WaitingLayer, nested: boolean) => {
    if ('runId' in item) rows.push({ type: 'pending', item, nested })
    else rows.push({ type: 'layer', item, nested })
  }
  stacked.reverse()
  for (const item of stacked) {
    const group = item.groupId ? groups.get(item.groupId) : undefined
    if (group?.presentation !== 'grouped') addRow(item, false)
    else if (!handled.has(group.id)) {
      handled.add(group.id)
      rows.push({ type: 'group', item: group, nested: false })
      if (expanded.has(group.id)) stacked.filter(member => member.groupId === group.id).forEach(member => addRow(member, true))
    }
  }
  return rows
}

export function trimLimits(item: { start: number; end: number }, edge: TrimEdge, total: number) {
  return edge === 'start' ? { min: 0, max: item.end - 1 } : { min: item.start + 1, max: total }
}

export function clampTrim(item: { start: number; end: number }, edge: TrimEdge, frame: number, total: number) {
  const { min, max } = trimLimits(item, edge, total)
  return Math.max(min, Math.min(max, Math.round(frame)))
}

function uniqueSorted(ranges: LayerTimingChange[]) {
  return ranges.sort((left, right) => left.start - right.start || left.end - right.end || left.id.localeCompare(right.id))
}

function snapTargets(scene: Composition, total: number, playhead: number, excluded: ReadonlySet<string>): SnapCandidate[] {
  const values: SnapCandidate[] = [
    { frame: 0, playhead: false },
    { frame: total, playhead: false },
    { frame: Math.max(0, Math.min(total, Math.round(playhead))), playhead: true },
  ]
  const unavailableGroups = new Set(scene.groups.filter(group => group.hidden || group.opacity <= 0).map(group => group.id))
  for (const layer of scene.layers) {
    if (excluded.has(layer.id) || layer.hidden || layer.opacity <= 0 || (layer.groupId && unavailableGroups.has(layer.groupId))) continue
    values.push({ frame: layer.start, playhead: false }, { frame: layer.end, playhead: false })
  }
  return values
}

function bestSnap(
  gesture: TimelineGesture,
  rawDelta: number,
  edges: Array<{ frame: number; min: number; max: number }>,
): { delta: number; frame: number } | null {
  if (!gesture.snap || gesture.pixelsPerFrame <= 0) return null
  const matches: Array<{ delta: number; frame: number; distance: number; playhead: boolean; cut?: boolean }> = []
  for (const edge of edges) for (const target of gesture.snapFrames) {
    const delta = target.frame - edge.frame
    if (delta < edge.min || delta > edge.max) continue
    const distance = Math.abs((edge.frame + rawDelta - target.frame) * gesture.pixelsPerFrame)
    if (distance <= 8) matches.push({ delta, frame: target.frame, distance, playhead: target.playhead, cut: target.cut })
  }
  matches.sort((left, right) => Number(!!right.cut) - Number(!!left.cut) || left.distance - right.distance || Number(right.playhead) - Number(left.playhead) || left.frame - right.frame)
  return matches[0] ?? null
}

/** Capture the frames and snap targets for one pointer gesture. Arrivals during the gesture cannot alter its snap behavior. */
export function beginTimelineGesture(
  scene: Composition,
  id: string,
  kind: TimelineGestureKind,
  playhead: number,
  trackWidth: number,
  snap: boolean,
  cuts: readonly number[] = findSceneCuts(scene).map(cut => cut.frame),
): TimelineGesture | null {
  const total = Math.round(scene.output.duration * scene.output.fps)
  if (total < 1 || trackWidth <= 0) return null
  const layer = scene.layers.find(item => item.id === id)
  const group = scene.groups.find(item => item.id === id)
  const item = layer ?? group
  if (!item) return null

  let originals: LayerTimingChange[]
  let minDelta = 0
  let maxDelta = 0
  let movable = true
  if (kind === 'move') {
    originals = group
      ? uniqueSorted([{ id: group.id, start: group.start, end: group.end }, ...scene.layers.filter(member => member.groupId === group.id).map(member => ({ id: member.id, start: member.start, end: member.end }))])
      : [{ id: item.id, start: item.start, end: item.end }]
    const projectMin = Math.min(...originals.map(range => range.start))
    const projectMax = Math.max(...originals.map(range => range.end))
    minDelta = -projectMin
    maxDelta = total - projectMax

    if (layer?.groupId) {
      const parent = scene.groups.find(candidate => candidate.id === layer.groupId)
      if (parent) {
        const parentSpan = parent.end - parent.start
        const childSpan = layer.end - layer.start
        movable = childSpan <= parentSpan
        minDelta = parent.start - layer.start
        maxDelta = parent.end - layer.end
      }
    }
    if (minDelta > maxDelta) movable = false
  } else {
    originals = [{ id: item.id, start: item.start, end: item.end }]
    minDelta = kind === 'start' ? -item.start : item.start + 1 - item.end
    maxDelta = kind === 'start' ? item.end - 1 - item.start : total - item.end
    const parent = layer?.groupId && scene.groups.find(group => group.id === layer.groupId)
    if (parent && kind === 'start') minDelta = Math.max(minDelta, parent.start - item.start)
    if (parent && kind === 'end') maxDelta = Math.min(maxDelta, parent.end - item.end)
    if (minDelta > maxDelta) movable = false
  }

  return {
    id, kind, originals, total,
    pixelsPerFrame: trackWidth / total,
    snap, snapFrames: [
      ...snapTargets(scene, total, playhead, new Set(originals.map(range => range.id))),
      ...cuts.map(frame => ({frame, playhead: false, cut: true})),
    ],
    minDelta, maxDelta, movable,
  }
}

/** Pure integer-frame preview for a move or edge trim. */
export function previewTimelineGesture(gesture: TimelineGesture, dx: number): TimelineTimingPreview {
  if (!gesture.movable || !Number.isFinite(dx) || gesture.pixelsPerFrame <= 0) return { ranges: [], snappedFrame: null }
  const rawDelta = dx / gesture.pixelsPerFrame
  const constrained = Math.max(gesture.minDelta, Math.min(gesture.maxDelta, Math.round(rawDelta)))
  let snappedFrame: number | null = null
  let delta = constrained

  if (gesture.kind === 'move') {
    const edges = gesture.originals.flatMap(range => [
      { frame: range.start, min: gesture.minDelta, max: gesture.maxDelta },
      { frame: range.end, min: gesture.minDelta, max: gesture.maxDelta },
    ])
    const match = bestSnap(gesture, rawDelta, edges)
    if (match) { delta = match.delta; snappedFrame = match.frame }
    const ranges = gesture.originals.map(range => ({ ...range, start: range.start + delta, end: range.end + delta }))
    return { ranges: ranges.filter((range, index) => range.start !== gesture.originals[index]?.start || range.end !== gesture.originals[index]?.end), snappedFrame }
  }

  const original = gesture.originals[0]
  if (!original) return { ranges: [], snappedFrame: null }
  const edgeFrame = original[gesture.kind]
  const match = bestSnap(gesture, rawDelta, [{ frame: edgeFrame, min: gesture.minDelta, max: gesture.maxDelta }])
  if (match) { delta = match.delta; snappedFrame = match.frame }
  const frame = edgeFrame + delta
  const range = gesture.kind === 'start'
    ? { ...original, start: frame }
    : { ...original, end: frame }
  return { ranges: range.start === original.start && range.end === original.end ? [] : [range], snappedFrame }
}

/** Apply only changed timing fields, preserving every other object and every unrelated arrival. */
export function applyTimelineTiming(scene: Composition, ranges: readonly LayerTimingChange[]): Composition {
  if (!ranges.length) return scene
  const byId = new Map(ranges.map(range => [range.id, range]))
  const total = scene.output.duration * scene.output.fps
  const update = <T extends Layer | LayerGroup>(item: T): T => {
    const range = byId.get(item.id)
    if (!range || (range.start === item.start && range.end === item.end)) return item
    if ('kind' in item && item.kind === 'sound' && range.start !== item.start && range.end === item.end) {
      return { ...item, ...trimSoundStart(item, range.start, total) }
    }
    return { ...item, start: range.start, end: range.end }
  }
  const layers = scene.layers.map(update)
  const groups = scene.groups.map(update)
  return layers.some((layer, index) => layer !== scene.layers[index]) || groups.some((group, index) => group !== scene.groups[index])
    ? { ...scene, layers, groups }
    : scene
}

export function trimLayer(scene: Composition, trim: LayerTrim): Composition {
  const total = scene.output.duration * scene.output.fps
  const update = <T extends Layer | LayerGroup>(item: T): T => {
    if (item.id !== trim.id) return item
    const frame = clampTrim(item, trim.edge, trim.frame, total)
    if ('kind' in item && item.kind === 'sound' && trim.edge === 'start') {
      return { ...item, ...trimSoundStart(item, frame, total) }
    }
    return { ...item, [trim.edge]: frame }
  }
  return { ...scene, layers: scene.layers.map(update), groups: scene.groups.map(update) }
}

export function trimSoundStart(layer: SoundLayer, start: number, total: number) {
  return { start, sourceOffset: Math.max(0, Math.min(total, layer.sourceOffset + start - layer.start)) }
}

export function moveSound(layer: SoundLayer, position: number, total: number): SoundLayer {
  const length = layer.end - layer.start
  const start = Math.max(0, Math.min(total - length, position))
  return { ...layer, start, end: start + length }
}

export function toggleLayerVisibility(scene: Composition, id: string): Composition {
  const toggle = <T extends Layer | LayerGroup>(item: T): T => item.id === id ? { ...item, hidden: !item.hidden } : item
  return { ...scene, layers: scene.layers.map(toggle), groups: scene.groups.map(toggle) }
}

export function makePendingLayerEditable(scene: Composition, slot: WaitingLayer): Composition {
  if (scene.layers.some(item => item.id === slot.id) || (slot.groupId && !scene.groups.some(group => group.id === slot.groupId))) return scene
  const item = slot.draft ?? { ...makeLayer(slot.kind, slot.id, slot.start, slot.end), name: slot.name, groupId: slot.groupId ?? null }
  const layers = [...scene.layers]
  const index = layers.findIndex(layer => slot.before?.includes(layer.id))
  layers.splice(index < 0 ? layers.length : index, 0, item)
  return { ...scene, layers }
}

export function applyLayerSuggestion(current: Layer, suggestion: LayerSuggestion): Layer {
  const { before, layer } = suggestion
  if (before.kind !== current.kind || layer.kind !== current.kind) return current
  const manualTiming = current.start !== before.start || current.end !== before.end
  const changes = Object.entries(layer).filter(([field, value]) => {
    if (field === 'id' || field === 'groupId' || field === 'kind') return false
    if (manualTiming && (field === 'start' || field === 'end')) return false
    if (field === 'hidden' && current.hidden !== before.hidden) return false
    if (field === 'textFit' && before.kind === 'text') return JSON.stringify(before.textFit ?? null) !== JSON.stringify(value ?? null)
    if (typeof value === 'object' && value !== null) {
      const key = field as keyof Layer
      const prior = JSON.stringify(before[key])
      return JSON.stringify(current[key]) === prior && JSON.stringify(value) !== prior
    }
    return before[field as keyof Layer] !== value
  })
  return { ...current, ...Object.fromEntries(changes) }
}

export function reorderSceneItem(current: Composition, selected: string | null, direction: number): Composition {
  const layer = current.layers.find(item => item.id === selected)
  const group = current.groups.find(item => item.id === selected)
  if (layer?.groupId) {
    const next = [...current.layers]
    const neighbors = next.filter(item => item.groupId === layer.groupId)
    const other = neighbors[neighbors.findIndex(item => item.id === layer.id) + direction]
    if (!other) return current
    const from = next.findIndex(item => item.id === layer.id)
    const to = next.findIndex(item => item.id === other.id)
    ;[next[from], next[to]] = [next[to]!, next[from]!]
    return { ...current, layers: next }
  }
  if (group || layer) {
    const blocks = new Map<string, Layer[]>()
    for (const item of current.layers) {
      const id = item.groupId ?? item.id
      const block = blocks.get(id)
      if (block) block.push(item)
      else blocks.set(id, [item])
    }
    const ids = [...blocks.keys()]
    const index = ids.indexOf((group ?? layer)!.id)
    const neighbor = ids[index + direction]
    if (index < 0 || !neighbor) return current
    ids[index + direction] = ids[index]!
    ids[index] = neighbor
    return { ...current, layers: ids.flatMap(id => blocks.get(id)!) }
  }
  return current
}
