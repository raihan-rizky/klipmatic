'use client'

import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { canvasLayerGeometry } from '../../../../packages/hyperframes/src/layer-canvas-geometry'
import {
  applyCanvasChange,
  canvasTargetKey,
  selectionBox,
  transformCanvasItem,
  type CanvasChange,
  type CanvasHandle,
} from '../../../../packages/hyperframes/src/canvas-transform'
import type { Composition } from '../../../../packages/hyperframes/src/layers'
import styles from './layerEditor.module.css'
import guideStyles from './LayerCanvasSelection.module.css'
import type { CanvasBounds } from '../../../../packages/hyperframes/src/layer-canvas-geometry'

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

export interface CanvasSelectionProps {
  scene: Composition
  images: Record<string, string>
  frame: number
  selected: string | null
  expanded: ReadonlySet<string>
  imageReady?(id: string): boolean
  onSelect(id: string): void
  onExpand(id: string): void
  onPause(): void
  onPreview(change: CanvasChange | null): void
  onCommit(build: (current: Composition) => Composition): void
}

const corners = { nw: 'northwest', ne: 'northeast', sw: 'southwest', se: 'southeast' } as const
export default function LayerCanvasSelection({
  scene,
  images, imageReady,
  frame,
  selected,
  expanded,
  onSelect,
  onExpand,
  onPause,
  onPreview,
  onCommit,
}: CanvasSelectionProps) {
  const gesture = useRef<{
    id: string
    selectedAtStart: string | null
    pointer: number
    frame: number
    source: Composition
    key: string
    rect: DOMRect
    x: number
    y: number
    bounds: CanvasBounds
    expandedParent: boolean
    groupId?: string
    handle: CanvasHandle
  } | null>(null)
  const [preview, setPreview] = useState<CanvasChange | null>(null)
  const [guides, setGuides] = useState<{ x?: number; y?: number }>({})
  const previewCallback = useRef(onPreview)
  previewCallback.current = onPreview
  useLayoutEffect(() => () => {
    if (gesture.current) {
      gesture.current = null
      previewCallback.current(null)
    }
  }, [])
  const hasImage = imageReady ?? ((id: string) => Boolean(images[id]))
  const geometry = canvasLayerGeometry(preview ? applyCanvasChange(scene, preview) : scene, frame, { hasImage })
  const box = selected && selectionBox(geometry, selected)
  const hitAt = (clientX: number, clientY: number, rect: DOMRect) => {
    const x = ((clientX - rect.left) * scene.output.width) / rect.width
    const y = ((clientY - rect.top) * scene.output.height) / rect.height
    return [...geometry]
      .reverse()
      .find(({ bounds: b }) => x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height)
  }

  function clear() {
    if (!gesture.current) return
    gesture.current = null
    setPreview(null)
    setGuides({})
    onPreview(null)
  }
  useLayoutEffect(() => {
    const g = gesture.current
    if (g && ((selected !== g.id && selected !== g.selectedAtStart) || frame !== g.frame || (g.groupId && expanded.has(g.groupId) !== g.expandedParent) || canvasTargetKey(scene, g.id) !== g.key)) clear()
  })
  function start(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || gesture.current) return
    const rect = event.currentTarget.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    const handle = (event.target as HTMLElement).closest<HTMLElement>('[data-corner]')?.dataset.corner as
      CanvasHandle | undefined
    const hit = hitAt(event.clientX, event.clientY, rect)
    const group = hit && scene.groups.find((item) => item.id === hit.groupId && item.presentation === 'grouped')
    const id = handle ? selected : group && !expanded.has(group.id) ? group.id : hit?.id
    const bounds = id && selectionBox(geometry, id)
    if (!id || !bounds) return
    event.preventDefault()
    event.currentTarget.focus({ preventScroll: true })
    onPause()
    onSelect(id)
    gesture.current = {
      id,
      selectedAtStart: selected,
      pointer: event.pointerId,
      frame,
      source: scene,
      bounds, groupId: group?.id, expandedParent: !!group && expanded.has(group.id),
      key: canvasTargetKey(scene, id),
      rect,
      x: event.clientX,
      y: event.clientY,
      handle: handle ?? 'move',
    }
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }
  function update(event: PointerEvent<HTMLDivElement>, release = false) {
    const g = gesture.current
    if (!g || g.pointer !== event.pointerId) return
    const dx = event.clientX - g.x,
      dy = event.clientY - g.y
    let delta = { x: dx * scene.output.width / g.rect.width, y: dy * scene.output.height / g.rect.height }
    if (g.handle === 'move' && Math.hypot(dx, dy) >= 0.5) {
      const others = geometry.filter(hit => hit.id !== g.id && hit.groupId !== g.id)
      const xs = [scene.output.width / 2, ...others.flatMap(({bounds: b}) => [b.x, b.x + b.width / 2, b.x + b.width])]
      const ys = [scene.output.height / 2, ...others.flatMap(({bounds: b}) => [b.y, b.y + b.height / 2, b.y + b.height])]
      const x = snapAxis(g.bounds.x, g.bounds.width, delta.x, xs, 8 * scene.output.width / g.rect.width)
      const y = snapAxis(g.bounds.y, g.bounds.height, delta.y, ys, 8 * scene.output.height / g.rect.height)
      delta = { x: x.delta, y: y.delta }
      if (!release) setGuides({ x: x.guide, y: y.guide })
    }
    const change =
      Math.hypot(dx, dy) >= 0.5 &&
      transformCanvasItem(
        g.source,
        g.id,
        g.frame,
        g.handle,
        delta,
        hasImage,
      )
    if (release) {
      clear()
      if (change)
        onCommit((current) =>
          canvasTargetKey(current, g.id) === g.key ? applyCanvasChange(current, change) : current,
        )
    } else {
      setPreview(change || null)
      onPreview(change || null)
    }
  }
  return (
    <div
      role="group"
      aria-label="Canvas layer selection"
      tabIndex={0}
      className={styles.canvasSelection}
      onPointerDown={start}
      onPointerMove={(event) => update(event)}
      onPointerUp={(event) => update(event, true)}
      onPointerCancel={clear}
      onLostPointerCapture={clear}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          clear()
        }
      }}
      onDoubleClick={(event) => {
        const hit = hitAt(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect())
        if (hit?.groupId && !expanded.has(hit.groupId)) {
          onExpand(hit.groupId)
          onSelect(hit.id)
        }
      }}
    >
      {guides.x !== undefined && <div data-testid="canvas-position-guide-x" className={guideStyles.guide+' '+guideStyles.vertical} style={{left: guides.x / scene.output.width * 100 + '%'}} aria-hidden="true" />}
      {guides.y !== undefined && <div data-testid="canvas-position-guide-y" className={guideStyles.guide+' '+guideStyles.horizontal} style={{top: guides.y / scene.output.height * 100 + '%'}} aria-hidden="true" />}
      {box && (
        <div
          className={styles.canvasBox}
          style={{
            left: (box.x / scene.output.width) * 100 + '%',
            top: (box.y / scene.output.height) * 100 + '%',
            width: (box.width / scene.output.width) * 100 + '%',
            height: (box.height / scene.output.height) * 100 + '%',
          }}
        >
          {Object.entries(corners).map(([key, name]) => (
            <span key={key} data-corner={key} aria-label={'Resize ' + name} className={styles.canvasCorner} />
          ))}
        </div>
      )}
    </div>
  )
}
