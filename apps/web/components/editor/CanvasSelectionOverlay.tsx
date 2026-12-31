'use client'

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { Move } from 'lucide-react'
import { CAPTION_SAFE_INSET, type VisualTransform } from '@klipmatic/engine'
import styles from './clipWorkspace.module.css'
import { moveTransform, resizeTransform, type ResizeCorner } from './canvasGeometry'

type Bounds = { width: number; height: number }

export type CanvasSelection =
  | { kind: 'caption'; positionX: number; positionY: number }
  | {
      kind: 'asset'
      trackId: string
      clipId: string
      transform: VisualTransform
      aspectRatio: number
    }

export type CanvasSelectionCommit =
  | { kind: 'caption'; positionX: number; positionY: number }
  | {
      kind: 'asset'
      trackId: string
      clipId: string
      transform: VisualTransform
    }

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max)
const round = (value: number) => Math.round(value * 1_000_000) / 1_000_000

export function CanvasSelectionOverlay({
  selection,
  bounds,
  captionSize,
  onCommit,
}: {
  selection: CanvasSelection | null
  bounds?: Bounds
  captionSize?: Bounds
  onCommit: (commit: CanvasSelectionCommit) => void
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const cleanupGesture = useRef<(() => void) | null>(null)
  const [display, setDisplay] = useState(selection)
  const minX = Math.min(.5, Math.max(.05, CAPTION_SAFE_INSET + (captionSize?.width ?? 0) / 2))
  const minY = Math.min(.5, Math.max(.05, CAPTION_SAFE_INSET + (captionSize?.height ?? 0) / 2))

  useEffect(() => setDisplay(selection), [selection])
  useEffect(() => () => cleanupGesture.current?.(), [])

  function beginGesture(
    event: ReactPointerEvent<HTMLElement>,
    mode: 'move' | ResizeCorner,
  ) {
    if (!display || event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    cleanupGesture.current?.()
    const pointerId = event.pointerId
    const startPoint = { x: event.clientX, y: event.clientY }
    const startSelection = display
    const rect = rootRef.current?.getBoundingClientRect()
    const gestureBounds = bounds ?? {
      width: rect?.width || 1,
      height: rect?.height || 1,
    }
    let current = startSelection

    const update = (pointer: PointerEvent) => {
      if (pointer.pointerId !== pointerId) return
      const delta = {
        x: pointer.clientX - startPoint.x,
        y: pointer.clientY - startPoint.y,
      }
      if (startSelection.kind === 'caption') {
        current = {
          kind: 'caption',
          positionX: round(clamp(
            clamp(startSelection.positionX, minX, 1 - minX) + delta.x / gestureBounds.width,
            minX, 1 - minX,
          )),
          positionY: round(clamp(
            clamp(startSelection.positionY, minY, 1 - minY) + delta.y / gestureBounds.height,
            minY, 1 - minY,
          )),
        }
      } else {
        current = {
          ...startSelection,
          transform: mode === 'move'
            ? moveTransform(startSelection.transform, delta, gestureBounds)
            : resizeTransform(
                startSelection.transform,
                mode,
                delta,
                gestureBounds,
                startSelection.aspectRatio,
              ),
        }
      }
      setDisplay(current)
    }
    const cleanup = () => {
      window.removeEventListener('pointermove', update)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', cancel)
      cleanupGesture.current = null
    }
    const commitCurrent = () => {
      if (current.kind === 'caption') onCommit(current)
      else onCommit({
        kind: 'asset',
        trackId: current.trackId,
        clipId: current.clipId,
        transform: current.transform,
      })
    }
    const finish = (pointer: PointerEvent) => {
      if (pointer.pointerId !== pointerId) return
      update(pointer)
      cleanup()
      commitCurrent()
    }
    const cancel = (pointer: PointerEvent) => {
      if (pointer.pointerId !== pointerId) return
      cleanup()
      setDisplay(startSelection)
    }
    cleanupGesture.current = cleanup
    window.addEventListener('pointermove', update)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', cancel)
  }

  if (!display) return null

  if (display.kind === 'caption') {
    const x = clamp(display.positionX, minX, 1 - minX)
    const y = clamp(display.positionY, minY, 1 - minY)
    return (
      <div ref={rootRef} className="pointer-events-none absolute inset-0">
        <button
          type="button"
          aria-label="Pindahkan caption"
          title="Geser caption. Gunakan tombol panah untuk penyesuaian kecil."
          className={styles.captionHandle}
          style={{ left: x * 100 + '%', top: y * 100 + '%',
            width: captionSize ? captionSize.width * 100 + '%' : 44,
            height: captionSize ? captionSize.height * 100 + '%' : 44 }}
          onPointerDown={(event) => beginGesture(event, 'move')}
          onKeyDown={event => {
            const directions: Record<string, [number, number]> = {
              ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
            }
            const direction = directions[event.key]
            if (!direction) return
            event.preventDefault()
            event.stopPropagation()
            const step = event.shiftKey ? 0.05 : 0.01
            onCommit({
              kind: 'caption',
              positionX: round(clamp(x + direction[0] * step, minX, 1 - minX)),
              positionY: round(clamp(y + direction[1] * step, minY, 1 - minY)),
            })
          }}
        ><Move size={17} aria-hidden="true" /></button>
      </div>
    )
  }

  const corners = [
    ['nw', 'kiri atas', '-left-5 -top-5 cursor-nwse-resize'],
    ['ne', 'kanan atas', '-right-5 -top-5 cursor-nesw-resize'],
    ['sw', 'kiri bawah', '-bottom-5 -left-5 cursor-nesw-resize'],
    ['se', 'kanan bawah', '-bottom-5 -right-5 cursor-nwse-resize'],
  ] as const

  return (
    <div ref={rootRef} className="pointer-events-none absolute inset-0 overflow-hidden">
      <div
        className="pointer-events-auto absolute cursor-move border border-primary touch-none"
        style={{
          left: `${display.transform.x * 100}%`,
          top: `${display.transform.y * 100}%`,
          width: `${display.transform.width * 100}%`,
          height: `${display.transform.height * 100}%`,
        }}
        aria-label="Pindahkan media"
        onPointerDown={(event) => beginGesture(event, 'move')}
      >
        {corners.map(([corner, label, position]) => (
          <button
            key={corner}
            type="button"
            aria-label={`Resize dari ${label}`}
            className={`absolute grid size-11 place-items-center touch-none after:size-2 after:border after:border-black after:bg-primary focus-visible:outline-2 ${position}`}
            onPointerDown={(event) => beginGesture(event, corner)}
          />
        ))}
      </div>
    </div>
  )
}
