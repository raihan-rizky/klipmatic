'use client'

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type {
  TimelineClip as TimelineClipType,
  TimeRange,
  TimelineCommand,
  TimelineTrack,
} from '@klipmatic/engine'
import type { ResolvedMediaAsset } from '@/lib/clipTypes'
import { TimelineMediaStrip } from './TimelineMediaStrip'
import { TimelineLayerBlock } from '../hyperframes/TimelineLayerRow'
import styles from '../hyperframes/layerEditor.module.css'
import workspace from './clipWorkspace.module.css'

type Edge = 'start' | 'end'

export function snapToEditPoint(time: number, targets: readonly number[], pixelsPerSecond: number) {
  let distance = 8 / pixelsPerSecond
  let result = time
  for (const target of targets) {
    const delta = Math.abs(target - time)
    if (delta <= distance) { distance = delta; result = target }
  }
  return result
}

export function TimelineClip({
  clip,
  asset, snap,
  track,
  fitted,
  name,
  readOnly,
  frameRate,
  sourceDuration,
  pixelsPerSecond,
  timelineDuration,
  playhead,
  snapTargets,
  selected,
  onSelect,
  onSeek, pauses,
  onEditScene,
  onCommand,
}: {
  asset?: ResolvedMediaAsset
  snap: boolean
  clip: TimelineClipType
  track: TimelineTrack
  fitted: boolean
  name: string
  readOnly?: boolean
  frameRate: number
  sourceDuration: number
  pixelsPerSecond: number
  timelineDuration: number
  playhead: number
  snapTargets: number[]
  selected: boolean
  onEditScene?: () => void
  onSelect: () => void
  onSeek?: (time: number) => void
  pauses?: readonly TimeRange[]
  onCommand: (command: TimelineCommand) => void
}) {
  const duration = clip.sourceOut - clip.sourceIn
  const locked = readOnly || track.locked
  const [dragStart, setDragStart] = useState(clip.timelineStart)
  const trimDrag = useRef<{ pointerId: number; x: number; edge: Edge; initial: number } | null>(null)
  const [trimPreview, setTrimPreview] = useState<{ edge: Edge; time: number } | null>(null)
  const sourceIn = trimPreview?.edge === 'start' ? trimPreview.time : clip.sourceIn
  const sourceOut = trimPreview?.edge === 'end' ? trimPreview.time : clip.sourceOut
  const cleanupGesture = useRef<(() => void) | null>(null)
  useEffect(() => setDragStart(clip.timelineStart), [clip.timelineStart])
  useEffect(() => () => cleanupGesture.current?.(), [])

  function snappedTime(raw: number): number {
    const frame = Math.round(raw * frameRate) / frameRate
    const targets = snap ? [playhead, ...snapTargets] : []
    const value = snapToEditPoint(frame, [...targets, ...targets.map(target => target - duration)], pixelsPerSecond)
    return Math.min(Math.max(value, 0), Math.max(0, timelineDuration - duration))
  }

  function beginMove(event: ReactPointerEvent<HTMLButtonElement>) {
    if (locked || event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    onSelect()
    cleanupGesture.current?.()
    const pointerId = event.pointerId
    const clientX = event.clientX
    const initial = clip.timelineStart
    let current = initial
    let moved = false
    const update = (pointer: PointerEvent) => {
      if (pointer.pointerId !== pointerId) return
      moved ||= Math.abs(pointer.clientX - clientX) >= 2
      current = snappedTime(initial + (pointer.clientX - clientX) / pixelsPerSecond)
      setDragStart(current)
    }
    const cleanup = () => {
      window.removeEventListener('pointermove', update)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', cancel)
      cleanupGesture.current = null
    }
    const commit = () => {
      if (!moved) return
      onCommand({
        type: 'moveClip',
        trackId: track.id,
        clipId: clip.id,
        timelineStart: current,
      })
    }
    const finish = (pointer: PointerEvent) => {
      if (pointer.pointerId !== pointerId) return
      update(pointer)
      cleanup()
      commit()
    }
    const cancel = (pointer: PointerEvent) => {
      if (pointer.pointerId !== pointerId) return
      cleanup()
      setDragStart(initial)
    }
    cleanupGesture.current = cleanup
    window.addEventListener('pointermove', update)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', cancel)
  }

  function commitTrim(edge: Edge, sourceTime: number) {
    onCommand({ type: 'trimClip', trackId: track.id, clipId: clip.id, edge, sourceTime })
  }

  function beginTrim(event: ReactPointerEvent<HTMLInputElement>, edge: Edge) {
    if (locked || event.button !== 0 || trimDrag.current) return
    event.preventDefault()
    event.currentTarget.focus({ preventScroll: true })
    event.currentTarget.setPointerCapture?.(event.pointerId)
    trimDrag.current = {
      pointerId: event.pointerId, x: event.clientX, edge,
      initial: edge === 'start' ? clip.sourceIn : clip.sourceOut,
    }
  }

  function cancelTrim() {
    trimDrag.current = null
    setTrimPreview(null)
  }

  function updateTrim(event: ReactPointerEvent<HTMLInputElement>, finish: boolean) {
    const drag = trimDrag.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const frames = Math.round((event.clientX - drag.x) * frameRate / pixelsPerSecond)
    const source = drag.initial + frames / frameRate
    const edgeTime = clip.timelineStart + source - clip.sourceIn
    const target = snap ? snapToEditPoint(edgeTime, [playhead, ...snapTargets], pixelsPerSecond) : edgeTime
    const time = Math.max(Number(event.currentTarget.min), Math.min(Number(event.currentTarget.max), source + target - edgeTime))
    if (finish) {
      cancelTrim()
      if (!locked && time !== drag.initial) commitTrim(drag.edge, time)
    } else {
      setTrimPreview({ edge: drag.edge, time })
    }
  }

  return (
    <div
      className={styles.clipBlock}
      data-selected={selected || undefined}
      style={{
        left: (dragStart + sourceIn - clip.sourceIn) * pixelsPerSecond,
        width: Math.max(fitted ? 1 : 44, (sourceOut - sourceIn) * pixelsPerSecond),
      }}
    >
      <button
        type="button"
        aria-label={`${track.name}, ${duration.toFixed(1)} detik`}
        aria-pressed={selected}
        data-timeline-clip={clip.id}
        onDoubleClick={onEditScene}
        onClick={onSelect}
        onPointerDown={beginMove}
        className={styles.trackHit}
      >
        <TimelineLayerBlock kind={track.type === 'audio' ? 'sound' : track.type} selected={selected}>
          {asset?.url && !asset.scene && track.type !== 'caption' && <TimelineMediaStrip key={asset.url}
            asset={asset} kind={track.type} sourceIn={sourceIn} sourceOut={sourceOut}
            rangeIn={clip.sourceIn} rangeOut={clip.sourceOut} pixelsPerSecond={pixelsPerSecond} />}
          <span className={styles.clipName}>{track.hidden || clip.muted && track.type === 'audio'
            ? track.type === 'audio' ? 'Dibisukan' : 'Disembunyikan' : name}</span>
          {pauses?.map(pause => <span key={pause.start} aria-hidden="true" className={workspace.pauseBand}
            style={{ left: (pause.start - clip.timelineStart) / duration * 100 + '%',
              width: (pause.end - pause.start) / duration * 100 + '%' }} />)}
        </TimelineLayerBlock>
      </button>
      {onSeek && clip.keyframes?.filter(key => key.sourceTime >= sourceIn && key.sourceTime <= sourceOut).map(key => {
        const time = clip.timelineStart + key.sourceTime - clip.sourceIn
        return <button key={key.sourceTime} type="button" className={workspace.motionKey}
          style={{ left: 'clamp(1px, calc(' + (key.sourceTime - sourceIn) / (sourceOut - sourceIn) * 100 + '% - 7px), calc(100% - 15px))' }}
          title={'Keyframe · ' + time.toFixed(2) + ' dtk'} aria-label={'Keyframe ' + time.toFixed(2) + ' detik'}
          onClick={() => { onSelect(); onSeek(time) }}><span aria-hidden="true">◆</span></button>
      })}
      {selected && !locked && (['start', 'end'] as const).map(edge => {
        const isStart = edge === 'start'
        const label = `Trim ${isStart ? 'awal' : 'akhir'} ${track.name}`
        return <input key={edge} type="range" className={styles.clipTrim} data-edge={edge}
          aria-label={label} title={label}
          min={isStart ? 0 : clip.sourceIn + 1 / frameRate}
          max={isStart ? clip.sourceOut - 1 / frameRate : Math.max(clip.sourceOut, sourceDuration)}
          step={1 / frameRate} value={isStart ? sourceIn : sourceOut}
          aria-valuetext={`${(isStart ? sourceIn : sourceOut).toFixed(2)} detik`}
          onPointerDown={event => beginTrim(event, edge)}
          onPointerMove={event => updateTrim(event, false)}
          onPointerUp={event => updateTrim(event, true)}
          onLostPointerCapture={cancelTrim} onPointerCancel={cancelTrim}
          onKeyDown={event => { if (event.key === 'Escape') cancelTrim() }}
          onChange={event => { if (!trimDrag.current) commitTrim(edge, Number(event.currentTarget.value)) }}
        />
      })}
    </div>
  )
}
