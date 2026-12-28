'use client'

import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  applyTimelineCommand,
  type EditSpecV3,
  type TimelineCommand,
  type TimelineContext,
} from '@klipmatic/engine'
import {
  detachLayer,
  mergeComposition,
  parseComposition,
  type Composition,
  type Layer,
} from '../../../../packages/hyperframes/src/layers'
import { applyCanvasChange, type CanvasChange } from '../../../../packages/hyperframes/src/canvas-transform'
import { Button } from '@/components/ui/button'
import type { ResolvedMediaAsset } from '@/lib/clipTypes'
import { sceneImages, sourceFrame } from '@/lib/scenePlacementMedia'
import { LayerTimeline } from '../hyperframes/LayerTimeline'
import LayerInspector from '../hyperframes/LayerInspector'
import type { CanvasSelectionProps } from '../hyperframes/LayerCanvasSelection'
import {
  reorderSceneItem,
  toggleLayerVisibility,
  applyTimelineTiming, beginTimelineGesture, previewTimelineGesture,
  type TimelineTimingPreview,
} from '../hyperframes/layerTimelineState'
import styles from '../hyperframes/layerEditor.module.css'
import { pinScene, type ScenePin } from './SceneSourcePicker'
import type { TimelineSelection } from './TimelineEditor'

const noop = () => {}
type Spot = { trackId: string; clipId: string }
type OpenScene = Spot & { legacy?: { pin: ScenePin; placementId: string; assetId: string } }
type Host = {
  clipId: string
  spec: EditSpecV3
  assets: ResolvedMediaAsset[]
  context: TimelineContext
  time: number
  locked: boolean
  select: (value: TimelineSelection | null) => void
  seek: (time: number) => void
  pause: () => void
  commit: (command: TimelineCommand, session?: string) => void
  endEdit: () => void
  report: (message: string) => void
}

export function useScenePlacementEditor(host: Host) {
  const [open, setOpen] = useState<OpenScene | null>(null)
  const [layerId, selectLayer] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(new Set<string>())
  const [timing, setTiming] = useState<TimelineTimingPreview | null>(null)
  const [canvas, setCanvas] = useState<CanvasChange | null>(null)
  const [loading, setLoading] = useState(false)
  const ticket = useRef(0)
  const latest = useRef(host)
  latest.current = host
  useEffect(
    () => () => {
      ticket.current++
    },
    [],
  )
  const track = host.spec.timeline.tracks.find((row) => row.id === open?.trackId)
  const clip = track?.clips.find((item) => item.id === open?.clipId)
  const existing = clip && host.spec.timeline.scenePlacements?.[clip.assetId]
  const legacy = clip && open?.legacy?.assetId === clip.assetId ? open.legacy : undefined
  const placement = existing ?? legacy?.pin
  const id = existing ? clip!.assetId : legacy?.placementId
  const scene = placement?.document
  const fps = scene?.output.fps ?? 30
  const locked =
    host.locked ||
    !!track?.locked ||
    !!(
      clip?.linkGroupId &&
      host.spec.timeline.tracks.some(
        (row) => row.locked && row.clips.some((c) => c.linkGroupId === clip.linkGroupId),
      )
    )
  const frame = scene && clip ? sourceFrame(clip.sourceIn + host.time - clip.timelineStart, scene) : 0
  const visible =
    !!clip &&
    !track?.hidden &&
    host.time >= clip.timelineStart &&
    host.time < clip.timelineStart + clip.sourceOut - clip.sourceIn
  const images = useMemo(() => (placement ? sceneImages(host.clipId, placement) : {}), [host.clipId, placement])
  const previewSpec = useMemo(
    () =>
      legacy && !existing && clip && track
        ? applyTimelineCommand(
            host.spec,
            {
              type: 'setPlacementScene',
              clipId: clip.id,
              trackId: track.id,
              document: legacy.pin.document,
              convert: { placementId: legacy.placementId, sourceId: legacy.pin.sourceId },
            },
            host.context,
          )
        : host.spec,
    [host.spec, host.context, legacy, existing, clip, track],
  )
  const override = useMemo(
    () =>
      id && scene && (timing || canvas)
        ? { assetId: id, document: timing ? applyTimelineTiming(scene, timing.ranges) : applyCanvasChange(scene, canvas!) }
        : undefined,
    [id, scene, timing, canvas],
  )
  function reset() {
    setTiming(null)
    setCanvas(null)
    setExpanded(new Set())
    selectLayer(null)
  }
  function close() {
    ticket.current++
    setLoading(false)
    setOpen(null)
    reset()
    if (clip && track) {
      host.select({ kind: 'clip', trackId: track.id, clipId: clip.id })
      requestAnimationFrame(() =>
        document
          .querySelector<HTMLElement>('[data-timeline-clip="' + CSS.escape(clip.id) + '"]')
          ?.focus({ preventScroll: true }),
      )
    }
  }
  function canOpen(spot: Spot) {
    const t = host.spec.timeline.tracks.find((row) => row.id === spot.trackId)
    const c = t?.clips.find((item) => item.id === spot.clipId)
    return (
      !host.locked &&
      t?.type === 'video' &&
      !t.locked &&
      !!c &&
      Boolean(
        host.spec.timeline.scenePlacements?.[c.assetId] ||
        host.assets.find((asset) => asset.id === c.assetId)?.sceneExportId,
      )
    )
  }
  async function enter(spot: Spot) {
    if (!canOpen(spot)) return
    const version = ++ticket.current
    const target = host.spec.timeline.tracks
      .find((t) => t.id === spot.trackId)!
      .clips.find((c) => c.id === spot.clipId)!
    const placed = host.spec.timeline.scenePlacements?.[target.assetId]
    const next: OpenScene = { ...spot }
    try {
      if (!placed) {
        setLoading(true)
        const source = host.assets.find((asset) => asset.id === target.assetId)!.sceneExportId!
        const pin = await pinScene(host.clipId, { kind: 'export', id: source }, crypto.randomUUID())
        next.legacy = { pin, assetId: target.assetId, placementId: 'scene:' + crypto.randomUUID() }
      }
      const current = latest.current
      const t = current.spec.timeline.tracks.find((t) => t.id === spot.trackId)
      const c = t?.clips.find((c) => c.id === spot.clipId)
      if (version !== ticket.current || current.locked || t?.locked || c?.assetId !== target.assetId) return
      reset()
      setOpen(next)
      current.pause()
      current.select({ kind: 'clip', ...spot })
      if (current.time < c.timelineStart || current.time >= c.timelineStart + c.sourceOut - c.sourceIn)
        current.seek(c.timelineStart)
      const doc = (placed ?? next.legacy!.pin).document
      const first = doc.layers.find((layer) => !layer.hidden && layer.kind !== 'effect' && layer.kind !== 'sound')
      selectLayer(
        doc.groups.find((g) => g.id === first?.groupId && g.presentation === 'grouped')?.id ?? first?.id ?? null,
      )
    } catch (error) {
      if (version === ticket.current) host.report(error instanceof Error ? error.message : 'Could not open scene.')
    } finally {
      if (version === ticket.current) setLoading(false)
    }
  }
  function change(build: (current: Composition) => Composition, session?: string) {
    if (!scene || !open || !clip || !track || locked) return
    try {
      const next = build(scene)
      if (next === scene) return
      host.commit(
        {
          type: 'setPlacementScene',
          trackId: track.id,
          clipId: clip.id,
          document: parseComposition(next),
          ...(legacy && !existing
            ? { convert: { placementId: legacy.placementId, sourceId: legacy.pin.sourceId } }
            : {}),
        },
        session,
      )
    } catch (cause) {
      host.report(cause instanceof Error ? cause.message : 'This change could not be applied.')
    }
  }
  function seek(frame: number) {
    if (!clip) return
    host.seek(
      clip.timelineStart +
        Math.max(0, Math.min(clip.sourceOut - clip.sourceIn - 1 / fps, frame / fps - clip.sourceIn)),
    )
  }
  function select(id: string) {
    selectLayer(id)
    const item = scene?.layers.find((layer) => layer.id === id) ?? scene?.groups.find((group) => group.id === id)
    if (item && (frame < item.start || frame >= item.end)) {
      host.pause()
      seek(item.start)
    }
  }
  const expand = (id: string) =>
    setExpanded((old) => {
      const next = new Set(old)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const visibility = (id: string) => change((doc) => toggleLayerVisibility(doc, id))
  const layer = scene?.layers.find((item) => item.id === layerId)
  const group = scene?.groups.find((item) => item.id === layerId)
  const interaction: CanvasSelectionProps | undefined =
    scene && visible && !locked
      ? {
          scene,
          images,
          frame,
          selected: layerId,
          expanded,
          onPause: host.pause,
          onSelect: selectLayer,
          onExpand: expand,
          onPreview: setCanvas,
          onCommit: change,
        }
      : undefined
  const inspector = scene && (
    <fieldset disabled={locked} className={styles.board}>
      <LayerInspector
        key={layerId}
        scene={scene}
        layer={layer}
        group={group}
        images={images}
        pending={[]}
        prompt=""
        busy={false}
        generationEnabled={false}
        onLayer={(id, patch, session) =>
          change(
            (doc) => ({
              ...doc,
              layers: doc.layers.map((item) =>
                item.id === id
                  ? ({
                      ...item,
                      ...(item.kind === 'text' && 'text' in patch && patch.text !== item.text
                        ? { textFit: null }
                        : {}),
                      ...patch,
                    } as Layer)
                  : item,
              ),
            }),
            session,
          )
        }
        onGroup={(id, patch) =>
          change((doc) => ({
            ...doc,
            groups: doc.groups.map((item) => (item.id === id ? { ...item, ...patch } : item)),
          }))
        }
        onGroupShift={(start) =>
          group && change(doc => {
            const gesture = beginTimelineGesture(doc, group.id, 'move', frame, doc.output.fps * doc.output.duration, false)
            return gesture ? applyTimelineTiming(doc, previewTimelineGesture(gesture, start - group.start).ranges) : doc
          })
        }
        onEndEdit={host.endEdit}
        onMove={(direction) => change((doc) => reorderSceneItem(doc, layerId, direction))}
        onRemove={() =>
          change((doc) =>
            mergeComposition(doc, {
              changes: layer ? [{ id: layer.id, value: null }] : [],
              ...(group ? { groups: doc.groups.filter((g) => g.id !== group.id) } : {}),
            }),
          )
        }
        onDetach={() => layer && change((doc) => detachLayer(doc, layer.id))}
        onSelect={select}
        onVisibility={visibility}
        onEditPending={noop}
        onRetry={noop}
        onPromptChange={noop}
        onSendPrompt={noop}
        onApplyStarterPrompt={noop}
        onAcceptSuggestion={noop}
        onCopySuggestion={noop}
      />
    </fieldset>
  )
  function rows(trackId: string, pixelsPerSecond: number) {
    if (!scene || !clip || !track || track.id !== trackId) return null
    const start = Math.round(clip.sourceIn * fps),
      end = Math.round(clip.sourceOut * fps)
    const cuts = host.spec.timeline.tracks
      .filter((t) => t.type === 'video' && !t.hidden)
      .flatMap((t) => t.clips.flatMap((c) => [c.timelineStart, c.timelineStart + c.sourceOut - c.sourceIn]))
      .map((t) => Math.round((clip.sourceIn + t - clip.timelineStart) * fps))
      .filter((f) => f >= start && f <= end)
    return (
      <section
        className={styles.inlineScene}
        aria-label="Scene layers"
        style={
          {
            marginLeft: clip.timelineStart * pixelsPerSecond,
            width: `calc(var(--clip-track-label, 192px) + ${(clip.sourceOut - clip.sourceIn) * pixelsPerSecond}px)`,
          } as CSSProperties
        }
      >
        <div className="flex items-center gap-3 bg-surface px-2 py-1">
          <strong className="text-xs">Scene layers</strong>
          <Button type="button" size="sm" variant="secondary" onClick={close}>
            Done
          </Button>
        </div>
        <LayerTimeline
          scene={scene}
          pending={[]}
          loading={false}
          frame={frame}
          selected={layerId}
          expanded={expanded}
          trim={null}
          timingPreview={timing}
          startFrame={start}
          endFrame={end}
          hostCuts={cuts}
          readOnly={locked}
          onSeek={(f) => {
            host.pause()
            seek(f)
          }}
          onSelect={select}
          onExpand={expand}
          onVisibility={visibility}
          onRetry={noop}
          onTrimPreview={noop}
          onTrim={noop}
          onTimingPreview={next => {
            setTiming(next)
            if (next) host.pause()
          }}
          onTimingCommit={ranges => {
            setTiming(null)
            host.pause()
            change(doc => applyTimelineTiming(doc, ranges))
            const active = ranges.find(range => range.id === layerId) ?? ranges[0]
            if (active) seek(Math.max(active.start, Math.min(frame, active.end - 1)))
          }}
        />
      </section>
    )
  }
  return {
    enter,
    canOpen,
    rows,
    inspector,
    interaction,
    override,
    previewSpec,
    clip,
    track,
    loading,
    isOpen: !!scene,
    cancel: () => {
      ticket.current++
      setOpen(null)
      setLoading(false)
      reset()
    },
  }
}
