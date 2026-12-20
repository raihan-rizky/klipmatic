import type { Composition, GeneratedTextFit, Layer, LayerGroup } from './layers'
import {
  canvasLayerGeometry,
  canvasLayoutBounds,
  type CanvasBounds,
  type CanvasLayerHit,
} from './layer-canvas-geometry'

export type CanvasHandle = 'move' | 'nw' | 'ne' | 'sw' | 'se'
export interface CanvasChange {
  id: string
  x: number
  y: number
  width?: number
  height?: number
  scale?: number
  size?: number
  textFit?: GeneratedTextFit
}

export function selectionBox(hits: readonly CanvasLayerHit[], id: string): CanvasBounds | null {
  const boxes = hits.filter((hit) => hit.id === id || hit.groupId === id).map((hit) => hit.layout ?? hit.bounds)
  if (!boxes.length) return null
  const x = Math.min(...boxes.map((b) => b.x)),
    y = Math.min(...boxes.map((b) => b.y))
  return {
    x,
    y,
    width: Math.max(...boxes.map((b) => b.x + b.width)) - x,
    height: Math.max(...boxes.map((b) => b.y + b.height)) - y,
  }
}

export function canvasTargetKey(scene: Composition, id: string) {
  const layer = scene.layers.find((item) => item.id === id)
  const group = scene.groups.find((item) => item.id === (layer?.groupId ?? id))
  const members = layer ? [layer] : scene.layers.filter((item) => item.groupId === id)
  const targets = new Set([id, group?.id, ...members.map((item) => item.id)])
  return JSON.stringify([
    scene.output,
    group,
    members,
    scene.layers.filter((item) => item.kind === 'effect' && item.targetId && targets.has(item.targetId)),
  ])
}

export function applyCanvasChange(scene: Composition, change: CanvasChange): Composition {
  const { id, ...patch } = change
  return {
    ...scene,
    layers: scene.layers.map((layer) => (layer.id === id ? ({ ...layer, ...patch } as Layer) : layer)),
    groups: scene.groups.map((group) => (group.id === id ? { ...group, ...patch } : group)),
  }
}

const clamp = (v: number, low: number, high: number) => Math.max(low, Math.min(high, v))
export function transformCanvasItem(
  scene: Composition,
  id: string,
  frame: number,
  handle: CanvasHandle,
  delta: { x: number; y: number },
  hasImage: (id: string) => boolean,
): CanvasChange | null {
  const hits = canvasLayerGeometry(scene, frame, { hasImage })
  const hit = hits.find((item) => item.id === id)
  const group = scene.groups.find((item) => item.id === id)
  const item: Layer | LayerGroup | undefined = group ?? scene.layers.find((layer) => layer.id === id)
  const box = selectionBox(hits, id)
  if (!item || !box || !box.width || !box.height) return null
  const sx = scene.output.width * (hit?.parentScale ?? 1),
    sy = scene.output.height * (hit?.parentScale ?? 1)
  const change: CanvasChange = { id, x: item.x, y: item.y }
  if (handle === 'move')
    return { ...change, x: clamp(item.x + delta.x / sx, -2, 2), y: clamp(item.y + delta.y / sy, -2, 2) }
  const west = handle.endsWith('w'),
    north = handle.startsWith('n')
  const dx = west ? -delta.x : delta.x,
    dy = north ? -delta.y : delta.y
  const factor = 1 + (dx * box.width + dy * box.height) / (box.width ** 2 + box.height ** 2)
  if ('scale' in item) change.scale = clamp(item.scale * factor, 0.05, 4)
  else {
    let min = Math.max(0.005 / item.width, 0.005 / item.height)
    let max = Math.min(2 / item.width, 2 / item.height)
    if (item.kind === 'text') {
      min = Math.max(min, 0.008 / item.size, item.textFit ? 0.008 / item.textFit.minSize : 0)
      max = Math.min(max, 0.45 / item.size, item.textFit ? 0.45 / item.textFit.minSize : Infinity)
    }
    const scale = clamp(factor, min, max)
    change.width = item.width * scale
    change.height = item.height * scale
    if (item.kind === 'text') {
      change.size = item.size * scale
      if (item.textFit) change.textFit = { ...item.textFit, minSize: item.textFit.minSize * scale }
    }
  }
  const resizedScene = applyCanvasChange(scene, change)
  const resizedHits = hits
    .filter((hit) => hit.id === id || hit.groupId === id)
    .map((hit) => {
      const layer = resizedScene.layers.find((item) => item.id === hit.id)!
      const parent = resizedScene.groups.find((item) => item.id === hit.groupId)
      return { ...hit, layout: canvasLayoutBounds(resizedScene, layer, parent, frame, { hasImage })! }
    })
  const resized = selectionBox(resizedHits, id)
  if (!resized) return null
  change.x = clamp(item.x + (box.x - resized.x + (west ? box.width - resized.width : 0)) / sx, -2, 2)
  change.y = clamp(item.y + (box.y - resized.y + (north ? box.height - resized.height : 0)) / sy, -2, 2)
  return change
}
