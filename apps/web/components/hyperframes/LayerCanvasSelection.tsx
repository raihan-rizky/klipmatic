'use client'

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { parseLayer, parseLayerGroup, type Composition } from '../../../../packages/hyperframes/src/layers'
import type { LayerPosition } from '../../../../packages/hyperframes/src/layer-runtime'
import type { CanvasBounds, CanvasLayerHit } from '../../../../packages/hyperframes/src/layer-canvas-geometry'
import styles from './LayerCanvasSelection.module.css'

interface GuideState { x?: number; y?: number }
interface PreviewState { position: LayerPosition; bounds: CanvasBounds; guides: GuideState }
interface Gesture {
  pointerId: number
  id: string
  startX: number
  startY: number
  rect: DOMRect
  base: LayerPosition
  parentScale: number
  bounds: CanvasBounds
  signature: string
  frame: number
  expanded: boolean
}

export interface LayerCanvasSelectionProps {
  scene: Composition
  geometry: readonly CanvasLayerHit[]
  selected?: string | null
  expanded?: ReadonlySet<string>
  frame?: number
  onSelect?: (id: string) => void
  onPause?: () => void
  onPreviewPosition?: (position: LayerPosition | null) => void
  onPosition?: (position: LayerPosition) => void
}

function union(bounds: readonly CanvasBounds[]): CanvasBounds | null {
  if (!bounds.length) return null
  const x = Math.min(...bounds.map(item => item.x)), y = Math.min(...bounds.map(item => item.y))
  const right = Math.max(...bounds.map(item => item.x + item.width)), bottom = Math.max(...bounds.map(item => item.y + item.height))
  return { x, y, width: right - x, height: bottom - y }
}

function selectionBounds(scene: Composition, geometry: readonly CanvasLayerHit[], id: string | null): CanvasBounds | null {
  if (!id) return null
  if (scene.groups.some(group => group.id === id)) return union(geometry.filter(hit => hit.groupId === id).map(hit => hit.bounds))
  return geometry.find(hit => hit.id === id)?.bounds ?? null
}

function positionOf(scene: Composition, id: string): LayerPosition | null {
  const item = scene.layers.find(layer => layer.id === id) ?? scene.groups.find(group => group.id === id)
  return item ? { id, x: item.x, y: item.y } : null
}

function positionSignature(scene: Composition, id: string): string {
  const item = scene.layers.find(layer => layer.id === id)
  const group = scene.groups.find(candidate => candidate.id === id) ??
    (item?.groupId ? scene.groups.find(candidate => candidate.id === item.groupId) : undefined)
  return JSON.stringify({
    item: item && [item.x, item.y, item.width, item.height, item.start, item.end, item.hidden, item.opacity, item.groupId],
    group: group && [group.x, group.y, group.scale, group.start, group.end, group.hidden, group.opacity],
    output: [scene.output.width, scene.output.height],
  })
}

function resolvedSelection(scene: Composition, hit: CanvasLayerHit, expanded: ReadonlySet<string>): string {
  const group = scene.groups.find(item => item.id === hit.groupId)
  return group?.presentation === 'grouped' && !expanded.has(group.id) ? group.id : hit.id
}

function inside(hit: CanvasLayerHit, x: number, y: number): boolean {
  const bounds = hit.bounds
  return x >= bounds.x && x < bounds.x + bounds.width && y >= bounds.y && y < bounds.y + bounds.height
}

function snapAxis(start: number, size: number, rawDelta: number, candidates: readonly number[], threshold: number): { delta: number; guide?: number } {
  const anchors = [start, start + size / 2, start + size]
  let best: { delta: number; guide: number; distance: number } | undefined
  for (const anchor of anchors) for (const guide of candidates) {
    const correction = guide - (anchor + rawDelta)
    const distance = Math.abs(correction)
    if (distance <= threshold && (!best || distance < best.distance)) best = { delta: rawDelta + correction, guide, distance }
  }
  return best ? { delta: best.delta, guide: best.guide } : { delta: rawDelta }
}

function constrainedPosition(scene: Composition, gesture: Gesture, dx: number, dy: number): LayerPosition {
  const frames = scene.output.duration * scene.output.fps
  const x = Math.max(-2, Math.min(2, gesture.base.x + dx / scene.output.width / gesture.parentScale))
  const y = Math.max(-2, Math.min(2, gesture.base.y + dy / scene.output.height / gesture.parentScale))
  const group = scene.groups.find(item => item.id === gesture.id)
  if (group) {
    const parsed = parseLayerGroup({ ...group, x, y }, frames)
    return { id: gesture.id, x: parsed.x, y: parsed.y }
  }
  const layer = scene.layers.find(item => item.id === gesture.id)
  if (!layer) return gesture.base
  const parsed = parseLayer({ ...layer, x, y }, frames)
  return { id: gesture.id, x: parsed.x, y: parsed.y }
}

function positionBounds(bounds: CanvasBounds, position: LayerPosition, gesture: Gesture, scene: Composition): CanvasBounds {
  const dx = (position.x - gesture.base.x) * scene.output.width * gesture.parentScale
  const dy = (position.y - gesture.base.y) * scene.output.height * gesture.parentScale
  return { ...bounds, x: bounds.x + dx, y: bounds.y + dy }
}

export default function LayerCanvasSelection({ scene, geometry, selected = null, expanded = new Set<string>(), frame = 0,
  onSelect, onPause, onPreviewPosition, onPosition }: LayerCanvasSelectionProps) {
  const surface = useRef<HTMLDivElement>(null)
  const gesture = useRef<Gesture | null>(null)
  const [preview, setPreview] = useState<PreviewState | null>(null)
  const box = preview?.bounds ?? selectionBounds(scene, geometry, selected)

  const clearGesture = () => {
    if (!gesture.current) return
    gesture.current = null
    setPreview(null)
    onPreviewPosition?.(null)
  }

  useEffect(() => {
    const active = gesture.current
    if (!active) return
    const expandedNow = scene.groups.some(group => group.id === active.id)
      ? expanded.has(active.id) : !!scene.layers.find(layer => layer.id === active.id)?.groupId &&
        expanded.has(scene.layers.find(layer => layer.id === active.id)!.groupId!)
    if (selected !== active.id || frame !== active.frame || expandedNow !== active.expanded || positionSignature(scene, active.id) !== active.signature) clearGesture()
  }, [scene, selected, expanded, frame])

  function updatePreview(event: ReactPointerEvent<HTMLDivElement>, active: Gesture): LayerPosition {
    const rawX = (event.clientX - active.startX) / active.rect.width * scene.output.width
    const rawY = (event.clientY - active.startY) / active.rect.height * scene.output.height
    const groupChildren = scene.groups.some(group => group.id === active.id)
      ? geometry.filter(hit => hit.groupId === active.id)
      : geometry.filter(hit => hit.id === active.id)
    const excludedIds = new Set(groupChildren.map(hit => hit.id))
    const neighbors = geometry.filter(hit => !excludedIds.has(hit.id) && hit.groupId !== active.id)
    const xCandidates = [scene.output.width / 2, ...neighbors.flatMap(hit => [hit.bounds.x, hit.bounds.x + hit.bounds.width / 2, hit.bounds.x + hit.bounds.width])]
    const yCandidates = [scene.output.height / 2, ...neighbors.flatMap(hit => [hit.bounds.y, hit.bounds.y + hit.bounds.height / 2, hit.bounds.y + hit.bounds.height])]
    const snappedX = snapAxis(active.bounds.x, active.bounds.width, rawX, xCandidates, 8 * scene.output.width / active.rect.width)
    const snappedY = snapAxis(active.bounds.y, active.bounds.height, rawY, yCandidates, 8 * scene.output.height / active.rect.height)
    const position = constrainedPosition(scene, active, snappedX.delta, snappedY.delta)
    const next = { position, bounds: positionBounds(active.bounds, position, active, scene), guides: { x: snappedX.guide, y: snappedY.guide } }
    setPreview(next)
    onPreviewPosition?.(position)
    return position
  }

  function pointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return
    onPause?.()
    const rect = event.currentTarget.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    const x = (event.clientX - rect.left) / rect.width * scene.output.width
    const y = (event.clientY - rect.top) / rect.height * scene.output.height
    const hit = [...geometry].reverse().find(item => inside(item, x, y))
    if (!hit) return
    const id = resolvedSelection(scene, hit, expanded)
    if (id !== selected) onSelect?.(id)
    const bounds = selectionBounds(scene, geometry, id)
    const base = positionOf(scene, id)
    if (!bounds || !base) return
    const parentScale = scene.groups.some(group => group.id === id) ? 1 : hit.parentScale
    const isGroup = scene.groups.some(group => group.id === id)
    gesture.current = {
      pointerId: event.pointerId, id, startX: event.clientX, startY: event.clientY, rect, base, parentScale, bounds,
      signature: positionSignature(scene, id), frame, expanded: isGroup ? expanded.has(id) : hit.groupId ? expanded.has(hit.groupId) : false,
    }
    try { event.currentTarget.setPointerCapture(event.pointerId) } catch { /* Pointer capture is unavailable in some test and browser contexts. */ }
  }

  function pointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const active = gesture.current
    if (active?.pointerId === event.pointerId) updatePreview(event, active)
  }

  function pointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const active = gesture.current
    if (!active || active.pointerId !== event.pointerId) return
    const travelled = Math.hypot(event.clientX - active.startX, event.clientY - active.startY)
    const final = travelled > .5 ? updatePreview(event, active) : active.base
    const moved = Math.abs(final.x - active.base.x) > 1e-7 || Math.abs(final.y - active.base.y) > 1e-7
    gesture.current = null
    setPreview(null)
    onPreviewPosition?.(null)
    if (moved) onPosition?.(final)
  }

  const boxStyle = box ? {
    left: `${box.x / scene.output.width * 100}%`, top: `${box.y / scene.output.height * 100}%`,
    width: `${box.width / scene.output.width * 100}%`, height: `${box.height / scene.output.height * 100}%`,
  } : undefined

  return <div ref={surface} className={styles.surface} role="group" aria-label="Canvas layer selection" tabIndex={0}
    data-dragging={gesture.current ? 'true' : 'false'} onPointerDown={pointerDown} onPointerMove={pointerMove}
    onPointerUp={pointerUp} onPointerCancel={clearGesture} onLostPointerCapture={clearGesture}
    onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); clearGesture() } }}>
    {box && selected && <div className={styles.selection} style={boxStyle} aria-hidden="true">
      <i className={`${styles.handle} ${styles.topLeft}`} /><i className={`${styles.handle} ${styles.topRight}`} />
      <i className={`${styles.handle} ${styles.bottomLeft}`} /><i className={`${styles.handle} ${styles.bottomRight}`} />
    </div>}
    {preview?.guides.x !== undefined && <div data-testid="canvas-position-guide-x" className={`${styles.guide} ${styles.vertical}`} style={{ left: `${preview.guides.x / scene.output.width * 100}%` }} aria-hidden="true" />}
    {preview?.guides.y !== undefined && <div data-testid="canvas-position-guide-y" className={`${styles.guide} ${styles.horizontal}`} style={{ top: `${preview.guides.y / scene.output.height * 100}%` }} aria-hidden="true" />}
  </div>
}
