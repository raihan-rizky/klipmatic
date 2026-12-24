'use client'

import { ChevronDown, ChevronRight, Eye, EyeOff, Volume2, VolumeX } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type DragEvent, type PointerEvent } from 'react'
import type { Composition, LayerKind } from '../../../../packages/hyperframes/src/layers'
import {
  beginTimelineGesture, clampTrim, layerStarterDragType, nearestStarterCut, previewTimelineGesture, timelineRows, transitionStarterDragType, trimLimits,
  type LayerTimingChange, type TimelineTimingPreview, type LayerTrim, type TimelineGesture, type TimelineGestureKind,
  type TrimEdge, type WaitingLayer,
} from './layerTimelineState'
import styles from './layerEditor.module.css'
import timelineStyles from './layerTimeline.module.css'
import { findSceneCuts } from '../../../../packages/hyperframes/src/scene-transitions'
import { EmptyLayerRow } from './EmptyLayerRow'

export const layerNames: Record<LayerKind, string> = {
  text: 'Text', image: 'Image', shape: 'Shape', background: 'Background', effect: 'Effect', action: '2D action', motion: '2D motion', sound: 'Sound effect',
}

type TimedItem = { id: string; name: string; start: number; end: number }
type LayerTimingPreview = TimelineTimingPreview
type ActiveDrag = {
  pointerId: number
  target: HTMLElement
  item: TimedItem
  kind: TimelineGestureKind
  x: number
  pixelWidth: number
  gesture: TimelineGesture | null
  legacy: boolean
  moved: boolean
  pointerCaptured: boolean
  preview: LayerTimingPreview | null
  selectionAtStart: string | null
  selectedByGesture: boolean
  groupId: string | null
  parentRange: { id: string; start: number; end: number } | null
}

export function LayerTimeline({ scene, pending, loading, generationAnimating = loading, animatingRows, frame, selected, expanded, trim, timingPreview, rowStatuses, sceneStrip, startFrame = 0, endFrame, hostCuts = [], transitionStarterFrames = [], readOnly = false, onSeek, onSelect, onClearSelection, onDropStarter, onExpand, onVisibility, onTimingPreview, onTimingCommit, onTrimPreview, onTrim, onRetry, onActivateEmpty }: {
  scene: Composition; pending: WaitingLayer[]; loading: boolean; frame: number; selected: string | null; expanded: ReadonlySet<string>; trim: LayerTrim | null
  startFrame?: number; endFrame?: number; hostCuts?: readonly number[]; readOnly?: boolean
  timingPreview?: LayerTimingPreview | null
  sceneStrip?: React.ReactNode
  rowStatuses?: Readonly<Record<string, React.ReactNode>>
  onSeek: (frame: number) => void; onSelect: (id: string) => void; onExpand: (id: string) => void; onRetry: (run: string) => void
  onVisibility: (id: string) => void; onTrimPreview: (trim: LayerTrim | null) => void; onTrim: (trim: LayerTrim) => void
  onTimingPreview?: (preview: LayerTimingPreview | null) => void
  onTimingCommit?: (ranges: LayerTimingChange[]) => void
  onActivateEmpty?: () => void
  onClearSelection?: () => void
  onDropStarter?: (id: string, frame: number) => void
  transitionStarterFrames?: readonly number[]
  generationAnimating?: boolean
  animatingRows?: ReadonlySet<string>
}) {
  const seekId = useId()
  const viewport = useRef<HTMLDivElement>(null)
  const rulerWell = useRef<HTMLDivElement>(null)
  const [dropFrame, setDropFrame] = useState<number | null>(null)
  const canvas = useRef<HTMLDivElement>(null)
  const drag = useRef<ActiveDrag | null>(null)
  const suppressClick = useRef(false)
  const zoomAnchor = useRef<{ frame: number; viewportX: number } | null>(null)
  const [zoom, setZoom] = useState(1)
  const [snap, setSnap] = useState(true)
  const [baseTrackWidth, setBaseTrackWidth] = useState(600)
  const [viewportWidth, setViewportWidth] = useState(760)
  const [labelWidth, setLabelWidth] = useState(160)
  const [localPreview, setLocalPreview] = useState<LayerTimingPreview | null>(null)
  const total = Math.round(scene.output.fps * scene.output.duration)
  const span = Math.max(1, (endFrame ?? total) - startFrame)
  const cuts = [...new Set([...findSceneCuts(scene).map(cut => cut.frame), ...hostCuts])].filter(f => f >= startFrame && f <= startFrame + span)
  const trackWidth = Math.max(endFrame === undefined ? 180 : 1, Math.round(baseTrackWidth * zoom))
  const pxPerFrame = trackWidth / span
  const hasTimingApi = typeof onTimingPreview === 'function' && typeof onTimingCommit === 'function'
  const pct = (value: number) => (value - startFrame) / span * 100 + '%'
  const seconds = (value: number) => `${(value / scene.output.fps).toFixed(2)} seconds`
  const rows = timelineRows(scene, pending, expanded)
  const renderedPreview = localPreview ?? timingPreview ?? (trim ? {
    ranges: [{ id: trim.id, ...((() => {
      const item = scene.layers.find(layer => layer.id === trim.id) ?? scene.groups.find(group => group.id === trim.id)
      return item ? { start: trim.edge === 'start' ? trim.frame : item.start, end: trim.edge === 'end' ? trim.frame : item.end } : { start: 0, end: 0 }
    })()) }],
    snappedFrame: null,
  } : null)
  const previewById = new Map(renderedPreview?.ranges.map(range => [range.id, range]) ?? [])

  function starterFrame(event: DragEvent<HTMLElement>) {
    const isTransition = event.dataTransfer.types.includes(transitionStarterDragType)
    if (readOnly || !onDropStarter || (!isTransition && !event.dataTransfer.types.includes(layerStarterDragType))) return null
    const rect = rulerWell.current?.getBoundingClientRect()
    const visible = viewport.current?.getBoundingClientRect()
    const labelRight = (visible?.left ?? 0) + labelWidth
    if (!rect || !rect.width || event.clientX < rect.left || event.clientX > rect.right ||
      (visible?.width && event.clientX < labelRight)) return null
    const offset = Math.round((event.clientX - rect.left) / rect.width * span)
    const at = startFrame + Math.min(span - 1, Math.max(0, offset))
    if (!isTransition) return at
    return nearestStarterCut(transitionStarterFrames.filter(cut => cut >= startFrame && cut < startFrame + span), at) ?? null
  }

  useLayoutEffect(() => {
    const host = viewport.current
    const label = canvas.current?.querySelector<HTMLElement>('[data-pinned-label]')
    if (!host) return
    const measure = () => {
      const width = host.clientWidth
      const labelSize = label?.getBoundingClientRect().width || 160
      if (width > 0) {
        const nextTrackWidth = Math.max(endFrame === undefined ? 180 : 1, width - labelSize)
        setViewportWidth(width)
        setLabelWidth(labelSize)
        setBaseTrackWidth(nextTrackWidth)
      }
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(host)
    if (label) observer.observe(label)
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    const anchor = zoomAnchor.current
    const host = viewport.current
    if (!anchor || !host) return
    const nextLeft = (anchor.frame - startFrame) / span * trackWidth - anchor.viewportX
    host.scrollLeft = Math.max(0, Math.min(trackWidth + labelWidth - viewportWidth, nextLeft))
    zoomAnchor.current = null
  }, [zoom, trackWidth, total, labelWidth, viewportWidth])

  function reportPreview(preview: LayerTimingPreview | null, legacyId?: string, legacyEdge?: TrimEdge) {
    setLocalPreview(preview)
    if (hasTimingApi) {
      onTimingPreview?.(preview)
      return
    }
    const range = preview?.ranges.find(item => item.id === legacyId)
    if (!range || !legacyId || !legacyEdge) { onTrimPreview(null); return }
    onTrimPreview({ id: legacyId, edge: legacyEdge, frame: range[legacyEdge] })
  }

  function releaseCapture(active: ActiveDrag) {
    if (!active.pointerCaptured) return
    const target = active.target
    try {
      if (target.isConnected && 'hasPointerCapture' in target && target.hasPointerCapture(active.pointerId)) target.releasePointerCapture(active.pointerId)
    } catch { /* Pointer capture can already be gone after cancellation. */ }
  }

  function cancelGesture(pointerId?: number) {
    const active = drag.current
    if (!active || (pointerId !== undefined && active.pointerId !== pointerId)) return
    drag.current = null
    releaseCapture(active)
    if (active.preview) reportPreview(null, active.item.id, active.kind === 'move' ? undefined : active.kind)
    else if (active.legacy) onTrimPreview(null)
  }

  function beginTrim(event: PointerEvent<HTMLInputElement>, item: TimedItem, edge: TrimEdge) {
    const width = hasTimingApi ? trackWidth : event.currentTarget.parentElement?.getBoundingClientRect().width ?? 0
    if (readOnly || pending.some(slot => slot.groupId === item.id) || event.button !== 0 || !width || drag.current) return
    event.preventDefault()
    event.currentTarget.focus({ preventScroll: true })
    event.currentTarget.setPointerCapture?.(event.pointerId)
    const gesture = hasTimingApi ? beginTimelineGesture(scene, item.id, edge, frame, trackWidth * total / span, snap, cuts) : null
    const layer = scene.layers.find(candidate => candidate.id === item.id)
    const parent = layer?.groupId ? scene.groups.find(candidate => candidate.id === layer.groupId) : undefined
    drag.current = {
      pointerId: event.pointerId, target: event.currentTarget, item, kind: edge, x: event.clientX, gesture,
      pixelWidth: width, legacy: !hasTimingApi, moved: false, pointerCaptured: true, preview: null, selectionAtStart: selected,
      selectedByGesture: false, groupId: layer?.groupId ?? (scene.groups.some(candidate => candidate.id === item.id) ? item.id : null),
      parentRange: parent ? { id: parent.id, start: parent.start, end: parent.end } : null,
    }
  }

  function previewPointer(active: ActiveDrag, clientX: number) {
    const dx = clientX - active.x
    if (active.legacy) {
      const edge = active.kind as TrimEdge
      const frameValue = clampTrim(active.item, edge, active.item[edge] + dx / Math.max(1, active.pixelWidth) * total, total)
      const range = edge === 'start'
        ? { id: active.item.id, start: frameValue, end: active.item.end }
        : { id: active.item.id, start: active.item.start, end: frameValue }
      const preview = range.start === active.item.start && range.end === active.item.end ? null : { ranges: [range], snappedFrame: null }
      active.preview = preview
      reportPreview(preview, active.item.id, edge)
      return preview
    }
    const preview = active.gesture ? previewTimelineGesture(active.gesture, dx) : { ranges: [], snappedFrame: null }
    if (preview.snappedFrame !== null && active.gesture?.snapFrames.some(target => target.cut && target.frame === preview.snappedFrame) && !cuts.includes(preview.snappedFrame)) {
      cancelGesture()
      return null
    }
    active.preview = preview.ranges.length || preview.snappedFrame !== null ? preview : null
    reportPreview(active.preview, active.item.id, active.kind === 'move' ? undefined : active.kind)
    return active.preview
  }

  function commitPointer(active: ActiveDrag, clientX: number) {
    const preview = previewPointer(active, clientX)
    drag.current = null
    if (active.moved) {
      suppressClick.current = true
      window.setTimeout(() => { suppressClick.current = false }, 0)
    }
    if (active.legacy) {
      const range = preview?.ranges[0]
      const edge = active.kind as TrimEdge
      reportPreview(null, active.item.id, edge)
      if (range && (range.start !== active.item.start || range.end !== active.item.end)) {
        onTrim({ id: active.item.id, edge, frame: range[edge] })
      }
      return
    }
    const ranges = preview?.ranges ?? []
    reportPreview(null, active.item.id, active.kind === 'move' ? undefined : active.kind)
    if (ranges.length) onTimingCommit?.(ranges)
  }

  function pointerMove(event: PointerEvent<HTMLElement>) {
    const active = drag.current
    if (!active || active.pointerId !== event.pointerId || active.target !== event.currentTarget) return
    if (active.kind === 'move' && !active.moved && Math.abs(event.clientX - active.x) < 4) return
    active.moved = true
    if (!active.pointerCaptured) {
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId)
        active.pointerCaptured = true
      } catch { /* The browser may have handed the touch gesture to scrolling. */ }
    }
    if (active.kind === 'move' && selected !== active.item.id && !active.selectedByGesture) {
      active.selectedByGesture = true
      onSelect(active.item.id)
    }
    previewPointer(active, event.clientX)
  }

  function pointerUp(event: PointerEvent<HTMLElement>) {
    const active = drag.current
    if (!active || active.pointerId !== event.pointerId || active.target !== event.currentTarget) return
    if (active.kind === 'move' && !active.moved) {
      drag.current = null
      if (active.preview) reportPreview(null, active.item.id)
      return
    }
    if (active.kind !== 'move') active.moved = true
    commitPointer(active, event.clientX)
  }

  function beginBody(event: PointerEvent<HTMLButtonElement>, item: TimedItem, type: 'layer' | 'group' | 'pending', hasPendingChildren: boolean) {
    if (readOnly || !hasTimingApi || type === 'pending' || event.button !== 0 || drag.current) return
    if (type === 'group' && hasPendingChildren) return
    const rect = event.currentTarget.parentElement?.getBoundingClientRect()
    const xInTrack = event.clientX - (rect?.left ?? 0)
    const start = (item.start - startFrame) / span * trackWidth
    const end = (item.end - startFrame) / span * trackWidth
    if (xInTrack < start || xInTrack > end) return
    const gesture = beginTimelineGesture(scene, item.id, 'move', frame, trackWidth * total / span, snap, cuts)
    if (!gesture) return
    const child = scene.layers.find(candidate => candidate.id === item.id)
    const parent = child?.groupId ? scene.groups.find(candidate => candidate.id === child.groupId) : undefined
    drag.current = {
      pointerId: event.pointerId, target: event.currentTarget, item, kind: 'move', x: event.clientX, gesture,
      pixelWidth: trackWidth, legacy: false, moved: false, pointerCaptured: false, preview: null, selectionAtStart: selected,
      selectedByGesture: false, groupId: child?.groupId ?? (type === 'group' ? item.id : null),
      parentRange: parent ? { id: parent.id, start: parent.start, end: parent.end } : null,
    }
  }

  function applyKeyboardMove(item: TimedItem, type: 'layer' | 'group' | 'pending', direction: number, hasPendingChildren: boolean) {
    if (readOnly || !hasTimingApi || type === 'pending' || (type === 'group' && hasPendingChildren)) return
    const gesture = beginTimelineGesture(scene, item.id, 'move', frame, trackWidth * total / span, false)
    if (!gesture) return
    const preview = previewTimelineGesture(gesture, Math.sign(direction) * pxPerFrame)
    if (preview.ranges.length) onTimingCommit?.(preview.ranges)
  }

  function commitKeyboardTrim(item: TimedItem, edge: TrimEdge, direction: number) {
    const next = clampTrim(item, edge, item[edge] + Math.sign(direction), total)
    if (next === item[edge]) return
    if (hasTimingApi) {
      onTimingCommit?.([edge === 'start'
        ? { id: item.id, start: next, end: item.end }
        : { id: item.id, start: item.start, end: next }])
    } else onTrim({ id: item.id, edge, frame: next })
  }

  useLayoutEffect(() => {
    const active = drag.current
    if (!active) return
    const current = active.gesture?.originals ?? [{ id: active.item.id, start: active.item.start, end: active.item.end }]
    const conflict = current.some(original => {
      const item = scene.layers.find(candidate => candidate.id === original.id) ?? scene.groups.find(candidate => candidate.id === original.id)
      return !item || item.start !== original.start || item.end !== original.end
    })
    const layer = scene.layers.find(candidate => candidate.id === active.item.id)
    const currentGroupId = layer?.groupId ?? (scene.groups.some(candidate => candidate.id === active.item.id) ? active.item.id : null)
    const parent = layer?.groupId ? scene.groups.find(candidate => candidate.id === layer.groupId) : undefined
    const parentChanged = (active.groupId !== currentGroupId)
      || (active.parentRange !== null && (!parent || parent.id !== active.parentRange.id || parent.start !== active.parentRange.start || parent.end !== active.parentRange.end))
    const groupBecamePending = scene.groups.some(group => group.id === active.item.id)
      && pending.some(slot => slot.groupId === active.item.id)
    const selectionChanged = active.selectedByGesture
      ? selected !== active.item.id && selected !== active.selectionAtStart
      : selected !== active.selectionAtStart
    const cut = active.preview?.snappedFrame
    const cutMoved = cut != null && active.gesture?.snapFrames.some(target => target.cut && target.frame === cut) && !cuts.includes(cut)
    if (readOnly || cutMoved || !active.target.isConnected || conflict || parentChanged || groupBecamePending || selectionChanged) cancelGesture()
  })

  useEffect(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && drag.current) {
        event.preventDefault()
        cancelGesture()
      }
    }
    document.addEventListener('keydown', handleEscape)
    return () => document.removeEventListener('keydown', handleEscape)
  })

  function zoomTo(nextZoom: number) {
    const next = Math.max(1, Math.min(8, nextZoom))
    if (next === zoom) return
    const host = viewport.current
    const currentScroll = host?.scrollLeft ?? 0
    zoomAnchor.current = { frame, viewportX: (frame - startFrame) / span * trackWidth - currentScroll }
    setZoom(next)
  }

  function fitTimeline() {
    zoomAnchor.current = null
    setZoom(1)
    if (viewport.current) viewport.current.scrollLeft = 0
  }

  const canvasStyle = {
    '--timeline-track-width': `${trackWidth}px`,
    '--timeline-canvas-width': `${labelWidth + trackWidth}px`,
    width: `${labelWidth + trackWidth}px`,
  } as CSSProperties
  const rowStyle = {
    gridTemplateColumns: `${labelWidth}px ${trackWidth}px`,
    width: `${labelWidth + trackWidth}px`,
    '--timeline-canvas-width': `${labelWidth + trackWidth}px`,
    '--timeline-track-width': `${trackWidth}px`,
  } as CSSProperties
  const snappedFrame = localPreview ? localPreview.snappedFrame : timingPreview?.snappedFrame ?? null

  return <section aria-label="Layer timeline" className={styles.timeline} data-starter-drop={!readOnly && dropFrame !== null || undefined}>
    <div className={timelineStyles.tools} role="toolbar" aria-label="Timeline controls">
      <span className={timelineStyles.snapStatus} role="status" aria-live="polite">{snappedFrame === null ? '' : `Snapped to frame ${snappedFrame}`}</span>
      <button type="button" className={timelineStyles.toolButton} aria-pressed={snap} onClick={() => setSnap(value => !value)}>Snap {snap ? 'on' : 'off'}</button>
      <button type="button" className={timelineStyles.toolButton} aria-label="Zoom out" disabled={zoom <= 1} onClick={() => zoomTo(zoom - 1)}>−</button>
      <span className={timelineStyles.zoomLabel}>{zoom}×</span>
      <button type="button" className={timelineStyles.toolButton} aria-label="Fit timeline" onClick={fitTimeline}>Fit</button>
      <button type="button" className={timelineStyles.toolButton} aria-label="Zoom in" disabled={zoom >= 8} onClick={() => zoomTo(zoom + 1)}>+</button>
    </div>
    <div ref={viewport} className={timelineStyles.viewport} role="region" aria-label="Timeline scroll area" tabIndex={0}
    onDragOver={onDropStarter && !readOnly ? event => {
      const at = starterFrame(event)
      setDropFrame(at)
      if (at === null) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
    } : undefined}
    onDragLeave={onDropStarter ? event => {
      const next = event.relatedTarget
      if (!(next instanceof Node) || !event.currentTarget.contains(next)) setDropFrame(null)
    } : undefined}
    onDrop={onDropStarter && !readOnly ? event => {
      const at = starterFrame(event)
      setDropFrame(null)
      if (at === null) return
      event.preventDefault()
      const type = event.dataTransfer.types.includes(transitionStarterDragType) ? transitionStarterDragType : layerStarterDragType
      const id = event.dataTransfer.getData(type)
      if (id) onDropStarter(id, at)
    } : undefined}
      onClick={onClearSelection ? event => {
        if (!(event.target as Element).closest('button, a, input, label')) onClearSelection()
      } : undefined}>
      <div ref={canvas} className={timelineStyles.scrollCanvas} style={canvasStyle}>
        <div className={`${styles.ruler} ${timelineStyles.row}`} style={rowStyle}>
          <label data-pinned-label="true" className={timelineStyles.pinnedLabel} htmlFor={seekId}>Playhead</label>
          <div ref={rulerWell} className={`${styles.rulerWell} ${timelineStyles.well}`} style={{ width: trackWidth, minWidth: trackWidth }}>
            <div className={styles.ticks} aria-hidden="true">{[0, 1, 2, 3, 4].map(mark => <span key={mark}>{Number(((startFrame + span * mark / 4) / scene.output.fps).toFixed(1))}s</span>)}</div>
            {cuts.map(cut => <i key={cut} className={styles.cutTick} style={{left: pct(cut)}} title={'Cut at frame ' + cut} aria-hidden="true" />)}
            <div className={styles.rulerMark} style={{ left: pct(frame) }} aria-hidden="true" />
            {!readOnly && dropFrame !== null && <div className={styles.starterDropGuide} style={{ left: pct(dropFrame) }} aria-hidden="true" />}
            <input id={seekId} className={styles.seek} type="range" min={startFrame} max={startFrame + span - 1} step={1} value={Math.min(frame, total - 1)}
              aria-valuetext={seconds(frame)} onChange={event => onSeek(Number(event.target.value))} />
          </div>
        </div>
        {sceneStrip}
        {!rows.length && (loading
          ? <div className={styles.shelfSkeleton} data-generating={generationAnimating} role="status"
            aria-label={generationAnimating ? "Preparing layers" : "Layers waiting for generation to resume"} />
          : <EmptyLayerRow onOpen={onActivateEmpty} style={rowStyle} />)}
        {rows.map(({ type, item, nested }) => {
          const pendingUpdates = pending.filter(value => value.id === item.id || type === 'group' && value.groupId === item.id)
          const failed = pendingUpdates.find(value => value.status === 'failed')
          const busy = pendingUpdates.some(value => value.status === 'pending')
          const parentHidden = 'groupId' in item && scene.groups.some(group => group.id === item.groupId && group.hidden)
          const hidden = ('hidden' in item && item.hidden) || parentHidden
          const active = selected === item.id
          const previewRange = previewById.get(item.id)
          const legacyTrim = trim?.id === item.id ? trim : null
          const timing = previewRange
            ? { ...item, start: previewRange.start, end: previewRange.end }
            : legacyTrim ? { ...item, [legacyTrim.edge]: legacyTrim.frame } : item
          const style = { '--clip-start': pct(timing.start), '--clip-end': pct(timing.end) } as CSSProperties
          const kind = 'kind' in item ? item.kind : 'group'
          const visibilityAction = type !== 'pending' && (kind === 'sound' ? item.hidden ? 'Unmute' : 'Mute' : item.hidden ? 'Show' : 'Hide')
          const label = kind === 'group' ? 'Style group' : layerNames[kind]
          const rowStatus = rowStatuses?.[item.id]
          const hasPendingChildren = type === 'group' && pending.some(value => value.groupId === item.id)
          const movable = !readOnly && hasTimingApi && type !== 'pending' && !(type === 'group' && hasPendingChildren)
          return <div className={`${styles.trackRow} ${timelineStyles.row}`} key={item.id} style={rowStyle}
            data-layer-id={item.id} data-selected={active} data-hidden={hidden} data-nested={nested || undefined}>
            <div data-pinned-label="true" className={`${styles.trackLabel} ${timelineStyles.pinnedLabel} ${timelineStyles.trackLabel}`}>
              {type === 'group' && <button type="button" className={styles.disclosure} aria-label={`${expanded.has(item.id) ? 'Collapse' : 'Expand'} ${item.name}`}
                aria-expanded={expanded.has(item.id)} onClick={() => onExpand(item.id)}>{expanded.has(item.id) ? <ChevronDown aria-hidden size={15} /> : <ChevronRight aria-hidden size={15} />}</button>}
              <div className={styles.trackIdentity}>
                <button type="button" className={styles.trackSelect} data-select-layer aria-pressed={active} onClick={() => onSelect(item.id)}>
                  <strong>{item.name}</strong><span>{rowStatus ?? (busy ? `${label} · Generating` : failed ? `${label} · Failed` : label)}</span>
                </button>
              </div>
              {visibilityAction && <button type="button" className={styles.visibility} disabled={readOnly} aria-label={`${visibilityAction} ${item.name}`}
                title={parentHidden ? 'Parent group is hidden' : `${visibilityAction} ${item.name}`} onClick={() => onVisibility(item.id)}>
                {kind === 'sound' ? (hidden ? <VolumeX aria-hidden size={16} /> : <Volume2 aria-hidden size={16} />)
                  : hidden ? <EyeOff aria-hidden size={16} /> : <Eye aria-hidden size={16} />}
              </button>}
              {failed && <button type="button" className={styles.trackRetry} aria-label={`Retry ${item.name}`} onClick={() => onRetry(failed.runId)}>Retry</button>}
            </div>
            <div className={`${styles.trackWell} ${timelineStyles.well}`} style={{ ...style, width: trackWidth, minWidth: trackWidth }}>
              <button type="button" className={`${styles.trackHit} ${movable ? timelineStyles.clipMove : type === 'group' && hasPendingChildren ? timelineStyles.groupMoveBlocked : ''}`}
                aria-label={`Select ${item.name} on timeline`} aria-pressed={active}
                onClick={event => {
                  if (suppressClick.current) { suppressClick.current = false; return }
                  const rect = event.currentTarget.getBoundingClientRect()
                  const at = startFrame + (event.clientX - rect.left) / rect.width * span
                  if (onClearSelection && event.detail > 0 && rect.width && (at < timing.start || at >= timing.end)) onClearSelection()
                  else onSelect(item.id)
                }}
                onPointerDown={event => type === 'pending' ? undefined : beginBody(event, item, type, hasPendingChildren)}
                onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={event => cancelGesture(event.pointerId)}
                onLostPointerCapture={event => cancelGesture(event.pointerId)}
                onKeyDown={event => {
                  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
                  if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
                  event.preventDefault()
                  applyKeyboardMove(item, type, event.key === 'ArrowLeft' ? -1 : 1, hasPendingChildren)
                }}>
                <span className={type === 'pending' ? item.status === 'failed' ? styles.failedBlock : styles.pendingBlock : styles.layerBlock}
                  data-kind={kind} data-generating={type === 'pending' && item.status === 'pending' && (animatingRows?.has(item.id) ?? loading) || undefined} aria-hidden="true">
                  <span>{type === 'pending' ? (typeof rowStatus === 'string' ? rowStatus : item.status === 'failed' ? 'Failed' : 'Generating') : hidden ? kind === 'sound' ? 'Muted' : 'Hidden' : 'text' in item ? item.text : kind === 'motion' ? item.name : label}</span>
                </span>
              </button>
              {snappedFrame !== null && <div className={timelineStyles.snapMarker} style={{ left: pct(snappedFrame) }} aria-hidden="true" />}
              <div className={styles.playhead} style={{ left: pct(frame) }} aria-hidden="true" />
              {!readOnly && dropFrame !== null && <div className={styles.starterDropGuide} style={{ left: pct(dropFrame) }} aria-hidden="true" />}
              {active && !readOnly && !hasPendingChildren && type !== 'pending' && (['start', 'end'] as const).map(edge => {
                if (timing[edge] < startFrame || timing[edge] > startFrame + span) return null
                const limits = trimLimits(timing, edge, total)
                return <input key={edge} className={styles.trimHandle} type="range" data-edge={edge} min={limits.min} max={limits.max} step={1}
                  value={timing[edge]} aria-label={`Trim ${edge} of ${item.name}`} aria-valuetext={seconds(timing[edge])}
                  title={`Drag to trim the ${edge}, or use the arrow keys`}
                  onPointerDown={event => beginTrim(event, item, edge)} onPointerMove={pointerMove} onPointerUp={pointerUp}
                  onPointerCancel={event => cancelGesture(event.pointerId)} onLostPointerCapture={event => cancelGesture(event.pointerId)}
                  onKeyDown={event => {
                    if (event.key === 'Escape') { event.preventDefault(); cancelGesture(); return }
                    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                      event.preventDefault()
                      commitKeyboardTrim(timing, edge, event.key === 'ArrowLeft' ? -1 : 1)
                    }
                  }}
                  onChange={event => {
                    if (!drag.current) {
                      const next = Number(event.target.value)
                      if (hasTimingApi) onTimingCommit?.([edge === 'start'
                        ? { id: item.id, start: next, end: timing.end }
                        : { id: item.id, start: timing.start, end: next }])
                      else onTrim({ id: item.id, edge, frame: next })
                    }
                  }} />
              })}
            </div>
          </div>
        })}
      </div>
    </div>
  </section>
}
