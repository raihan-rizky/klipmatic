'use client'

import { Fragment, type CSSProperties, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import {
  findTransitionJoints,
  type TransitionJoint,
  EditSpecV3,
  TimelineCommand,
  TimelineTransition,
  VisualTransform,
} from '@klipmatic/engine'
import { TimelineToolbar } from './TimelineToolbar'
import { TimelineTrack } from './TimelineTrack'
import { TimelineRuler } from '../hyperframes/TimelineRuler'
import styles from '../hyperframes/layerEditor.module.css'
import { CLIP_LAYER_TRACK_PREFIX } from '@/lib/clipTimelineLayers'

export type TimelineSelection =
  | { kind: 'track'; trackId: string }
  | { kind: 'clip'; trackId: string; clipId: string }
  | { kind: 'joint'; joint: TransitionJoint }
  | { kind: 'transition'; transitionId: string }

export interface TimelineTransport {
  split(): void
  remove(): void
}

export interface TimelineEditorProps {
  layerActions?: ReactNode
  assetNames?: Record<string, string>
  readOnly?: boolean
  sceneRows?: (trackId:string, pixelsPerSecond:number)=>ReactNode
  onEditScene?: (trackId:string, clipId:string)=>void
  spec: EditSpecV3
  candidateDuration: number
  playhead: number
  selected: TimelineSelection | null
  onPlayheadChange: (time: number) => void
  onSelectionChange: (selection: TimelineSelection | null) => void
  onCommand: (command: TimelineCommand) => void
  canUndo: boolean
  canRedo: boolean
  onUndo: () => void
  onRedo: () => void
  playing: boolean
  onTogglePlay: () => void
  onAssetDrop?: (
    assetId: string,
    placement: { timelineStart?: number; transform?: VisualTransform },
  ) => void
  transitionDragActive?: boolean
  onShowShortcuts: () => void
  transportRef?: MutableRefObject<TimelineTransport | null>
}

function timelineTime(time: number) {
  const seconds = Math.floor(time)
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

const RULER_INTERVALS = [.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600]
const TIMELINE_END_PADDING = 8

export function TimelineEditor(props: TimelineEditorProps) {
  const [manualScale, setManualScale] = useState<number | null>(36)
  const [fitWidth, setFitWidth] = useState(0)
  const [status, setStatus] = useState('')
  const scrollRef = useRef<HTMLDivElement>(null)
  const rulerWellRef = useRef<HTMLDivElement>(null)
  const playheadRef = useRef<HTMLDivElement>(null)
  const selectedTrackId = props.selected?.kind === 'track' || props.selected?.kind === 'clip'
    ? props.selected.trackId
    : null
  const selectedTrack = useMemo(
    () => props.spec.timeline.tracks.find((track) => track.id === selectedTrackId),
    [selectedTrackId, props.spec.timeline.tracks],
  )
  const requestedClipId = props.selected?.kind === 'clip' ? props.selected.clipId : null
  const selectedClipId = selectedTrack?.clips.find(clip => clip.id === requestedClipId)?.id
  const canEdit = Boolean(selectedClipId && !selectedTrack?.locked && !props.readOnly)
  const joints = useMemo(() => findTransitionJoints(props.spec), [props.spec])
  const { duration, tracks } = props.spec.timeline
  const timelineEnd = useMemo(() => tracks.reduce(
    (end, track) => track.clips.reduce(
      (last, clip) => Math.max(last, clip.timelineStart + clip.sourceOut - clip.sourceIn),
      end,
    ),
    duration,
  ), [duration, tracks])
  const fitScale = fitWidth > 0 && timelineEnd > 0 ? fitWidth / timelineEnd : 36
  const fitted = manualScale === null
  const pixelsPerSecond = manualScale ?? fitScale
  const axisWidth = timelineEnd * pixelsPerSecond
  const position = Math.min(duration, Math.max(0, props.playhead))
  const tickInterval = RULER_INTERVALS.find(interval => interval * pixelsPerSecond >= 60 && timelineEnd / interval <= 180)
    ?? Math.max(timelineEnd / Math.max(1, Math.floor(axisWidth / 60)), .5)

  const measureFitWidth = useCallback(() => {
    const scroll = scrollRef.current
    const label = rulerWellRef.current?.previousElementSibling
    const width = scroll && label ? scroll.clientWidth - label.getBoundingClientRect().width : 0
    return Math.max(0, width - TIMELINE_END_PADDING)
  }, [])
  const revealPlayhead = useCallback(() => {
    const scroll = scrollRef.current
    const marker = playheadRef.current
    if (!scroll || !marker || fitted) return
    const rail = rulerWellRef.current?.previousElementSibling?.getBoundingClientRect().width ?? 0
    const visible = scroll.clientWidth - rail
    const timeX = marker.offsetLeft - rail
    if (visible > 0 && (timeX < scroll.scrollLeft || timeX > scroll.scrollLeft + visible - 12)) {
      scroll.scrollLeft = Math.max(0, timeX - visible * .65)
    }
  }, [fitted])
  useLayoutEffect(revealPlayhead, [revealPlayhead, position, pixelsPerSecond])
  useLayoutEffect(() => {
    const scroll = scrollRef.current
    const label = rulerWellRef.current?.previousElementSibling
    if (!scroll || !label) return
    const measure = () => {
      setFitWidth(measureFitWidth())
      revealPlayhead()
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(scroll)
    observer.observe(label)
    return () => observer.disconnect()
  }, [measureFitWidth, revealPlayhead])

  function fitTimeline() {
    const width = measureFitWidth()
    if (!scrollRef.current || !width) return
    scrollRef.current.scrollLeft = 0
    setFitWidth(width)
    setManualScale(null)
  }

  function zoomIn() {
    if (pixelsPerSecond >= 160) return
    setManualScale(Math.min(160, pixelsPerSecond + Math.min(12, pixelsPerSecond / 2)))
  }

  function zoomOut() {
    if (fitted) return
    const next = pixelsPerSecond - Math.min(12, pixelsPerSecond / 3)
    if (fitWidth > 0 && pixelsPerSecond >= fitScale && next <= fitScale) fitTimeline()
    else setManualScale(Math.max(Math.min(16, fitScale), next))
  }

  const split = () => {
    if (!selectedClipId || !selectedTrack || !canEdit) return
    props.onCommand({
      type: 'splitClip',
      trackId: selectedTrack.id,
      clipId: selectedClipId,
      outputTime: props.playhead,
    })
  }
  const remove = () => {
    if (!selectedClipId || !selectedTrack || !canEdit) return
    if (selectedTrack.id.startsWith(CLIP_LAYER_TRACK_PREFIX) && selectedTrack.clips.length === 1 &&
        selectedTrack.id !== props.spec.timeline.primaryTrackId) {
      props.onCommand({ type: 'deleteTrack', trackId: selectedTrack.id })
      return
    }
    props.onCommand({
      type: 'deleteClip',
      trackId: selectedTrack.id,
      clipId: selectedClipId,
    })
  }
  const [popoverJoint, setPopoverJoint] = useState<TransitionJoint | null>(null)

  useEffect(() => {
    const transportRef = props.transportRef
    if (!transportRef) return
    transportRef.current = { split, remove }
    return () => {
      transportRef.current = null
    }
  })

  const addTransition = (
    target: TimelineTransition['target'],
    type: TimelineTransition['type'],
    duration: number,
  ) => {
    const id = crypto.randomUUID()
    props.onCommand({
      type: 'addTransition',
      transition: { id, type, duration, target },
    })
    props.onSelectionChange({ kind: 'transition', transitionId: id })
    setStatus('Transition ditambahkan.')
  }

  return (
    <section
      role="region"
      aria-label="Timeline editor"
      className={`${styles.shell} ${styles.clipTimeline}`}
    >
      <div className={styles.clipTimelineHeader}>
        <div className={styles.clipTimelineHeading}>
          <h2>Timeline</h2>
          <span className={styles.timecode}>{timelineTime(position)} / {timelineTime(duration)}</span>
        </div>
        <TimelineToolbar
          playing={props.playing}
          canEdit={canEdit}
          canUndo={props.canUndo}
          canRedo={props.canRedo}
          fitted={fitted}
          onTogglePlay={props.onTogglePlay}
          onSplit={split}
          onDelete={remove}
          onUndo={props.onUndo}
          onRedo={props.onRedo}
          onZoomIn={zoomIn}
          onZoomOut={zoomOut}
          onFit={fitTimeline}
          onShowShortcuts={props.onShowShortcuts}
        />
        {props.layerActions && <div className={styles.clipTimelineActions}>{props.layerActions}</div>}
      </div>
      <div ref={scrollRef} className={`timeline-scroll ${styles.clipTimelineScroll}`} data-fit={fitted || undefined}>
        <div className={styles.clipTimelineGrid} style={{
          '--clip-axis-width': `${axisWidth}px`, '--clip-mark-spacing': `${tickInterval * pixelsPerSecond}px`,
        } as CSSProperties}>
          <TimelineRuler end={timelineEnd} value={position} step={1 / props.spec.output.frameRate}
            width={axisWidth} wellRef={rulerWellRef} tickInterval={tickInterval} showEnd={fitted}
            formatTick={time => Number.isInteger(time) ? timelineTime(time) : `${Number(time.toFixed(1))}s`}
            formatValue={time => `${time.toFixed(2)} detik`} onSeek={time => props.onPlayheadChange(Math.min(time, duration))} />
          <div
            ref={playheadRef}
            aria-label={`Playhead ${position.toFixed(1)} detik`}
            className={styles.playhead}
            style={{ left: `calc(var(--track-label) + ${position * pixelsPerSecond}px)` }}
          />
          {tracks.map((track) => (
            <Fragment key={track.id}><TimelineTrack
              onEditScene={props.onEditScene && (clipId=>props.onEditScene!(track.id,clipId))}
              track={track}
              fitted={fitted}
              assetNames={props.assetNames}
              readOnly={props.readOnly}
              candidateDuration={props.candidateDuration}
              timelineDuration={duration}
              pixelsPerSecond={pixelsPerSecond}
              playhead={props.playhead}
              selected={props.selected}
              onSelectionChange={props.onSelectionChange}
              onCommand={props.onCommand}
              onAssetDrop={props.onAssetDrop}
              primary={track.id === props.spec.timeline.primaryTrackId}
              joints={joints.filter((joint) => joint.trackId === track.id)}
              transitions={props.spec.timeline.transitions}
              transitionDragActive={Boolean(props.transitionDragActive)}
              onAddTransition={addTransition}
              onInvalidTransitionDrop={() => {
                setStatus('Split clip terlebih dahulu untuk menambahkan transition.')
              }}
              frameRate={props.spec.output.frameRate}
              popoverJoint={
                popoverJoint && popoverJoint.trackId === track.id ? popoverJoint : null
              }
              onOpenPopover={setPopoverJoint}
              onClosePopover={() => setPopoverJoint(null)}
            />{props.sceneRows?.(track.id,pixelsPerSecond)}</Fragment>
          ))}
        </div>
      </div>
      <p role="status" aria-live="polite" className="sr-only">{status}</p>
    </section>
  )
}
