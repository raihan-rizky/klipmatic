'use client'

import { ChevronDown, ChevronRight, Eye, EyeOff, GripVertical, Lock, Unlock, Volume2, VolumeX } from 'lucide-react'
import { useState } from 'react'
import type {
  TimelineTransition,
  TimeRange,
  TimelineCommand,
  TimelineTrack as TimelineTrackType,
  TransitionJoint,
  VisualTransform,
} from '@klipmatic/engine'
import type { ResolvedMediaAsset } from '@/lib/clipTypes'
import { snapToEditPoint, TimelineClip } from './TimelineClip'
import type { TimelineSelection } from './TimelineEditor'
import { JointTransitionPopover } from './JointTransitionPopover'
import { TRANSITION_MIME } from './TransitionLibrary'
import { TimelineTransitionIcon } from './TimelineTransitionIcon'
import { TimelineTransitionTarget } from './TimelineTransitionTarget'
import { TimelineLayerLabel } from '../hyperframes/TimelineLayerRow'
import styles from '../hyperframes/layerEditor.module.css'

const TRACK_DRAG_TYPE = 'application/x-klipmatic-visual-track'

export function TimelineTrack({
  track,
  fitted,
  assetNames,
  media, snap, sceneDisclosure,
  markerTimes = [], onSeek, pauses,
  readOnly,
  sourceDuration,
  timelineDuration,
  pixelsPerSecond,
  playhead,
  selected,
  onSelectionChange,
  onEditScene,
  onCommand,
  onAssetDrop,
  primary,
  reorderable = false,
  joints,
  transitions,
  frameRate,
  popoverJoint,
  onOpenPopover,
  onClosePopover,
  transitionDragActive,
  onAddTransition,
  onInvalidTransitionDrop,
}: {
  track: TimelineTrackType
  fitted: boolean
  assetNames?: Record<string, string>
  media: ReadonlyMap<string, ResolvedMediaAsset>
  snap: boolean
  markerTimes?: number[]
  onSeek?: (time: number) => void
  pauses?: ReadonlyArray<TimeRange & { clipId: string }>
  sceneDisclosure?: { expanded: boolean; toggle: () => void }
  readOnly?: boolean
  onEditScene?: (clipId: string) => void
  sourceDuration: (assetId: string) => number
  timelineDuration: number
  pixelsPerSecond: number
  playhead: number
  selected: TimelineSelection | null
  onSelectionChange: (selection: TimelineSelection) => void
  onCommand: (command: TimelineCommand) => void
  onAssetDrop?: (
    assetId: string,
    placement: { timelineStart?: number; transform?: VisualTransform },
  ) => void
  primary: boolean
  reorderable?: boolean
  joints: TransitionJoint[]
  transitions: TimelineTransition[]
  frameRate: number
  popoverJoint: TransitionJoint | null
  onOpenPopover: (joint: TransitionJoint) => void
  onClosePopover: () => void
  transitionDragActive: boolean
  onAddTransition: (
    target: TimelineTransition['target'],
    type: TimelineTransition['type'],
    duration: number,
  ) => void
  onInvalidTransitionDrop: () => void
}) {
  const [dropTarget, setDropTarget] = useState(false)
  const snapTargets = track.clips.flatMap((clip) => [
    clip.timelineStart,
    clip.timelineStart + clip.sourceOut - clip.sourceIn,
  ])
  const active = (selected?.kind === 'clip' || selected?.kind === 'track') && selected.trackId === track.id
  const detail = primary ? 'Utama' : track.clips.length ? `${track.clips.length} klip` : 'Kosong'
  const VisibilityIcon = track.type === 'audio'
    ? track.hidden ? VolumeX : Volume2
    : track.hidden ? EyeOff : Eye
  const visibilityAction = track.hidden ? `Tampilkan ${track.name}` : `Sembunyikan ${track.name}`
  const lockAction = track.locked ? `Buka kunci ${track.name}` : `Kunci ${track.name}`

  return (
    <div className={`${styles.trackRow} ${styles.clipTrack}`} data-selected={active || undefined} data-hidden={track.hidden || undefined}
      data-track-id={track.id} data-drop-target={dropTarget || undefined}
      onDragOver={event => {
        if (!reorderable || readOnly || !event.dataTransfer.types.includes(TRACK_DRAG_TYPE)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
        setDropTarget(true)
      }}
      onDragLeave={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropTarget(false)
      }}
      onDrop={event => {
        setDropTarget(false)
        if (!reorderable || readOnly || !event.dataTransfer.types.includes(TRACK_DRAG_TYPE)) return
        event.preventDefault()
        const trackId = event.dataTransfer.getData(TRACK_DRAG_TYPE)
        if (trackId && trackId !== track.id) onCommand({ type: 'reorderTrack', trackId, order: track.order })
      }}>
      <TimelineLayerLabel name={track.name} label={track.name} detail={detail} selected={active}
        leading={<>{sceneDisclosure && <button type="button" className={styles.disclosure}
          aria-label={'Layer ' + track.name} aria-expanded={sceneDisclosure.expanded} onClick={sceneDisclosure.toggle}>
          {sceneDisclosure.expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
        </button>}{reorderable && !readOnly && !track.locked && <span draggable className={styles.trackGrip}
          title={`Geser untuk mengurutkan ${track.name}`} onDragStart={event => {
            event.dataTransfer.effectAllowed = 'move'
            event.dataTransfer.setData(TRACK_DRAG_TYPE, track.id)
            onSelectionChange({ kind: 'track', trackId: track.id })
          }}><GripVertical size={15} aria-hidden="true" /></span>}</>}
        onSelect={() => onSelectionChange({ kind: 'track', trackId: track.id })}>
        <button
          type="button"
          className={styles.visibility}
          aria-label={visibilityAction}
          title={visibilityAction}
          aria-pressed={track.hidden}
          disabled={readOnly || track.locked}
          onClick={() => onCommand({ type: 'setTrackHidden', trackId: track.id, hidden: !track.hidden })}
        >
          <VisibilityIcon size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={styles.visibility}
          aria-label={lockAction}
          title={lockAction}
          aria-pressed={track.locked}
          disabled={readOnly}
          onClick={() => onCommand({ type: 'setTrackLocked', trackId: track.id, locked: !track.locked })}
        >
          {track.locked ? <Lock size={16} aria-hidden="true" /> : <Unlock size={16} aria-hidden="true" />}
        </button>
      </TimelineLayerLabel>
      <div
        className={styles.trackWell}
        aria-label={`${track.name} timeline drop area`}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes('application/x-klipmatic-asset')) {
            event.preventDefault()
            event.dataTransfer.dropEffect = 'copy'
          } else if (event.dataTransfer.types.includes(TRANSITION_MIME)) {
            event.preventDefault()
            event.dataTransfer.dropEffect = 'none'
          }
        }}
        onDrop={(event) => {
          if (event.dataTransfer.types.includes(TRANSITION_MIME)) {
            event.preventDefault()
            onInvalidTransitionDrop()
            return
          }
          const raw = event.dataTransfer.getData('application/x-klipmatic-asset')
          if (!raw) return
          event.preventDefault()
          try {
            const assetId = (JSON.parse(raw) as { assetId?: unknown }).assetId
            if (typeof assetId !== 'string') return
            const rect = event.currentTarget.getBoundingClientRect()
            const pointerTime = (event.clientX - rect.left) / pixelsPerSecond
            const timelineStart = Math.min(
              timelineDuration,
              Math.max(0, snapToEditPoint(Math.round(pointerTime * frameRate) / frameRate,
                snap ? [...markerTimes, ...snapTargets, playhead] : [], pixelsPerSecond)),
            )
            onAssetDrop?.(assetId, { timelineStart })
          } catch {
            // Ignore drag payloads from outside Klipmatic.
          }
        }}
      >
        {track.clips.map((clip) => (
          <TimelineClip
            key={clip.id}
            clip={clip}
            asset={media.get(clip.assetId)} snap={snap}
            onSeek={onSeek} pauses={track.type === 'audio' ? pauses?.filter(pause => pause.clipId === clip.id) : undefined}
            track={track}
            fitted={fitted}
            name={track.type === 'caption' ? track.name : assetNames?.[clip.assetId] ?? track.name}
            readOnly={readOnly}
            frameRate={frameRate}
            sourceDuration={sourceDuration(clip.assetId)}
            pixelsPerSecond={pixelsPerSecond}
            timelineDuration={timelineDuration}
            playhead={playhead}
            snapTargets={snapTargets.filter((target) =>
              target !== clip.timelineStart &&
              target !== clip.timelineStart + clip.sourceOut - clip.sourceIn
            ).concat(markerTimes)}
            selected={selected?.kind === 'clip' && selected.trackId === track.id && selected.clipId === clip.id}
            onEditScene={onEditScene && (() => onEditScene(clip.id))}
            onSelect={() => onSelectionChange({ kind: 'clip', trackId: track.id, clipId: clip.id })}
            onCommand={onCommand}
          />
        ))}
        {primary ? joints.map((joint) => (
          <TimelineTransitionTarget
            key={`${joint.fromClipId}:${joint.toClipId}`}
            left={joint.outputTime * pixelsPerSecond}
            ariaLabel={`Sambungan ${joint.fromClipId} ke ${joint.toClipId}`}
            onSelect={() => {
              onSelectionChange({ kind: 'joint', joint })
              onOpenPopover(joint)
            }}
            onAdd={(type, duration) => onAddTransition({
              kind: 'between-clips',
              trackId: joint.trackId,
              fromClipId: joint.fromClipId,
              toClipId: joint.toClipId,
            }, type, Math.min(duration, joint.maxDuration))}
          />
        )) : null}
        {popoverJoint ? (
          <JointTransitionPopover
            joint={popoverJoint}
            left={popoverJoint.outputTime * pixelsPerSecond}
            frameRate={frameRate}
            onAdd={(type, duration) => {
              onClosePopover()
              onAddTransition({
                kind: 'between-clips',
                trackId: popoverJoint.trackId,
                fromClipId: popoverJoint.fromClipId,
                toClipId: popoverJoint.toClipId,
              }, type, duration)
            }}
            onClose={onClosePopover}
          />
        ) : null}
        {!primary && track.type === 'video' ? track.clips.flatMap((clip) => {
          const duration = clip.sourceOut - clip.sourceIn
          return (['in', 'out'] as const).map((edge) => (
            <TimelineTransitionTarget
              key={`${clip.id}:${edge}`}
              left={(clip.timelineStart + (edge === 'out' ? duration : 0)) * pixelsPerSecond}
              ariaLabel={`${edge === 'in' ? 'Masuk' : 'Keluar'} transition ${track.name}`}
              visible={transitionDragActive}
              onAdd={(type, requestedDuration) => onAddTransition({
                kind: 'clip-edge',
                clipId: clip.id,
                edge,
              }, type, Math.min(requestedDuration, duration, 2))}
            />
          ))
        }) : null}
        {transitions.flatMap((transition) => {
          let left: number | null = null
          if (transition.target.kind === 'between-clips' && transition.target.trackId === track.id) {
            const target = transition.target
            const joint = joints.find((candidate) =>
              candidate.fromClipId === target.fromClipId &&
              candidate.toClipId === target.toClipId
            )
            left = joint ? joint.outputTime * pixelsPerSecond : null
          } else if (transition.target.kind === 'clip-edge') {
            const target = transition.target
            const clip = track.clips.find((candidate) => candidate.id === target.clipId)
            if (clip) {
              left = (clip.timelineStart + (target.edge === 'out'
                ? clip.sourceOut - clip.sourceIn
                : 0)) * pixelsPerSecond
            }
          }
          return left === null ? [] : [(
            <TimelineTransitionIcon
              key={transition.id}
              transition={transition}
              left={left}
              selected={selected?.kind === 'transition' && selected.transitionId === transition.id}
              onSelect={() => onSelectionChange({
                kind: 'transition',
                transitionId: transition.id,
              })}
            />
          )]
        })}
      </div>
    </div>
  )
}
