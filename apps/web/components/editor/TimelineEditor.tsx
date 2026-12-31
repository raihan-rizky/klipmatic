'use client'

import { Fragment, type CSSProperties, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import { BookmarkPlus, Flag, Magnet } from 'lucide-react'
import {
  findTransitionJoints,
  type TransitionJoint,
  type TimeRange,
  type TimelineMarker,
  EditSpecV3,
  TimelineCommand,
  TimelineTransition,
  VisualTransform,
  type TimelineTrack as Track,
  type TimelineClip as Clip,
} from '@klipmatic/engine'
import type { ResolvedMediaAsset } from '@/lib/clipTypes'
import { TimelineToolbar } from './TimelineToolbar'
import { MarkerDialog } from './MarkerDialog'
import workspace from './clipWorkspace.module.css'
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
  marker?(): void
}

export interface TimelineEditorProps {
  pauses?: ReadonlyArray<TimeRange & { clipId: string }>
  layerActions?: ReactNode
  assetNames?: Record<string, string>
  readOnly?: boolean
  assets?: ResolvedMediaAsset[]
  sceneLayers?: {
    renderRows: (track: Track, clip: Clip, pixelsPerSecond: number, snap: boolean) => ReactNode
    childSelected: boolean
    deleteChild?: () => void
  }
  onEditScene?: (trackId: string, clipId: string) => void
  sourceDuration?: (assetId: string) => number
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
  const [manualScale, setManualScale] = useState<number | null>(null)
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
  const [expandedTracks, setExpandedTracks] = useState<ReadonlySet<string>>(() => new Set())
  const [snap, setSnap] = useState(true)
  const [markerEditor, setMarkerEditor] = useState<{ time: number; initial?: TimelineMarker } | null>(null)
  const markers = props.spec.timeline.markers ?? []
  const media = useMemo(() => new Map(props.assets?.map(asset => [asset.id, asset])), [props.assets])
  const scene = props.sceneLayers
  function expandTrack(id: string, show: boolean) {
    setExpandedTracks(previous => {
      const next = new Set(previous)
      if (show) next.add(id)
      else next.delete(id)
      return next
    })
  }
  const canEdit = Boolean(selectedClipId && !selectedTrack?.locked && !props.readOnly && !scene?.childSelected)
  const joints = useMemo(() => findTransitionJoints(props.spec), [props.spec])
  const { duration, tracks } = props.spec.timeline
  const displayedTracks = useMemo(() => [
    ...tracks.filter(track => track.type === 'video').sort((a, b) => b.order - a.order),
    ...tracks.filter(track => track.type !== 'video'),
  ], [tracks])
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
    if (scene?.childSelected) { scene.deleteChild?.(); return }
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

  function openMarker(marker = markers.find(item => Math.abs(item.time - position) <= .5 / props.spec.output.frameRate)) {
    if (props.readOnly) return
    const time = marker?.time ?? position
    props.onPlayheadChange(time)
    setMarkerEditor({ time, initial: marker })
  }

  useEffect(() => {
    const transportRef = props.transportRef
    if (!transportRef) return
    transportRef.current = { split, remove, marker: openMarker }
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
        <div className={styles.timelineScope}>
          <div className={styles.clipTimelineHeading}>
            <h2>Timeline</h2>
            <span className={styles.timecode}>{timelineTime(position)} / {timelineTime(duration)}</span>
          </div>
          <button type="button" className={styles.snapButton} aria-label="Penanda timeline" title="Penanda timeline (M)"
            disabled={props.readOnly} onClick={() => openMarker()}><BookmarkPlus size={16} aria-hidden="true" /></button>
          <button type="button" className={styles.snapButton} aria-label="Snap ke potongan" title="Snap ke potongan dan penanda"
            aria-pressed={snap} onClick={() => setSnap(!snap)}><Magnet size={16} aria-hidden="true" /></button>
        </div>
        <TimelineToolbar
          canDelete={scene?.childSelected ? !!scene.deleteChild : canEdit}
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
            formatValue={time => `${time.toFixed(2)} detik`} onSeek={time => props.onPlayheadChange(Math.min(time, duration))}>
            {markers.map(marker => <button key={marker.id} type="button" className={workspace.markerFlag}
              aria-label={marker.name + ', ' + marker.time.toFixed(2) + ' detik'} title={marker.name}
              style={{ left: Math.max(0, Math.min(axisWidth - 17, marker.time * pixelsPerSecond)) }}
              onClick={() => props.onPlayheadChange(marker.time)} onDoubleClick={() => openMarker(marker)}>
              <Flag size={13} fill="currentColor" aria-hidden="true" /></button>)}
          </TimelineRuler>
          <div
            ref={playheadRef}
            aria-label={`Playhead ${position.toFixed(1)} detik`}
            className={styles.playhead}
            style={{ left: `calc(var(--track-label) + ${position * pixelsPerSecond}px)` }}
          />
          {displayedTracks.map(track => {
            const placements = scene && track.type === 'video' ? track.clips.filter(clip =>
              props.spec.timeline.scenePlacements?.[clip.assetId] || media.get(clip.assetId)?.sceneExportId,
            ) : []
            const expanded = expandedTracks.has(track.id)
            function editScene(clipId: string) {
              if (!placements.some(clip => clip.id === clipId)) return
              expandTrack(track.id, true)
              props.onEditScene?.(track.id, clipId)
            }
            return <Fragment key={track.id}><TimelineTrack
              media={media} snap={snap}
              markerTimes={markers.map(marker => marker.time)} onSeek={props.onPlayheadChange} pauses={props.pauses}
              sceneDisclosure={placements.length ? { expanded, toggle: () => {
                expandTrack(track.id, !expanded)
                if (!expanded && placements.length === 1 && !props.spec.timeline.scenePlacements?.[placements[0]!.assetId]) {
                  props.onEditScene?.(track.id, placements[0]!.id)
                }
                if (expanded && scene?.childSelected && selectedTrackId === track.id)
                  props.onSelectionChange({ kind: 'track', trackId: track.id })
              } } : undefined}
              onEditScene={editScene}
              track={track}
              fitted={fitted}
              assetNames={props.assetNames}
              readOnly={props.readOnly}
              sourceDuration={props.sourceDuration ?? (() => props.candidateDuration)}
              timelineDuration={duration}
              pixelsPerSecond={pixelsPerSecond}
              playhead={props.playhead}
              selected={props.selected}
              onSelectionChange={props.onSelectionChange}
              onCommand={props.onCommand}
              onAssetDrop={props.onAssetDrop}
              primary={track.id === props.spec.timeline.primaryTrackId}
              reorderable={track.type === 'video' && tracks.some(item => item.type === 'video' && item.id !== track.id)}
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
            />
              {expanded && placements.map(clip => scene!.renderRows(track, clip, pixelsPerSecond, snap))}
            </Fragment>
          })}
        </div>
      </div>
      <p role="status" aria-live="polite" className="sr-only">{status}</p>
      {markerEditor && !props.readOnly && <MarkerDialog {...markerEditor} markers={markers} onCommand={props.onCommand}
        onSeek={props.onPlayheadChange} onClose={() => setMarkerEditor(null)} />}
    </section>
  )
}
