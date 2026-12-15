import type { LayerSceneDto, LayerSuggestion } from '@/lib/hyperframes/layers'
import { makeLayer, type Composition, type Layer, type LayerGroup } from '../../../../packages/hyperframes/src/layers'

export type WaitingLayer = LayerSceneDto['pending'][number]
export type TrimEdge = 'start' | 'end'
export type LayerTrim = { id: string; edge: TrimEdge; frame: number }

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

export function trimLayer(scene: Composition, trim: LayerTrim): Composition {
  const update = <T extends Layer | LayerGroup>(item: T): T => item.id === trim.id
    ? { ...item, [trim.edge]: clampTrim(item, trim.edge, trim.frame, scene.output.duration * scene.output.fps) }
    : item
  return { ...scene, layers: scene.layers.map(update), groups: scene.groups.map(update) }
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
    return before[field as keyof Layer] !== value
  })
  return { ...current, ...Object.fromEntries(changes) }
}
