'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import {
  applyTimelineCommand,
  type EditSpecV3,
  type TimelineCommand,
  type TimelineContext,
  type TimelineTrack,
  type TimelineClip,
} from '@klipmatic/engine'
import {
  detachLayer,
  mergeComposition,
  parseComposition,
  type Composition,
  type Layer,
} from '../../../../packages/hyperframes/src/layers'
import { applyCanvasChange, type CanvasChange } from '../../../../packages/hyperframes/src/canvas-transform'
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
  const [groupExpansion, setGroupExpansion] = useState<Record<string, Set<string>>>({})
  const [childSelected, setChildSelected] = useState(false)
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
  const expanded = clip ? groupExpansion[clip.id] ?? new Set(scene?.groups.map(group => group.id)) : new Set<string>()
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
    setChildSelected(false)
    selectLayer(null)
  }
  function openPlaced(spot: OpenScene, doc: Composition) {
    ticket.current++
    setLoading(false)
    reset()
    setOpen(spot)
    const visibleLayers = doc.layers.filter(layer => !layer.hidden && layer.kind !== 'effect' && layer.kind !== 'sound')
    const first = visibleLayers.find(layer => layer.kind === 'text') ?? visibleLayers[0] ?? doc.layers[0]
    selectLayer(
      doc.groups.find(group => group.id === first?.groupId && group.presentation === 'grouped')?.id ?? first?.id ?? null,
    )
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
      openPlaced(next, (placed ?? next.legacy!.pin).document)
      current.pause()
      current.select({ kind: 'clip', ...spot })
      if (current.time < c.timelineStart || current.time >= c.timelineStart + c.sourceOut - c.sourceIn)
        current.seek(c.timelineStart)
    } catch (error) {
      if (version === ticket.current) host.report(error instanceof Error ? error.message : 'Could not open scene.')
    } finally {
      if (version === ticket.current) setLoading(false)
    }
  }
  function change(build: (current: Composition) => Composition, session?: string, target = clip, row = track) {
    if (!target || !row || host.locked || row.locked || (target.linkGroupId && host.spec.timeline.tracks.some(
      other => other.locked && other.clips.some(item => item.linkGroupId === target.linkGroupId),
    ))) return
    const pin = host.spec.timeline.scenePlacements?.[target.assetId]
    const conversion = !pin && target.id === clip?.id ? legacy : undefined
    const doc = pin?.document ?? conversion?.pin.document
    if (!doc) return
    try {
      const next = build(doc)
      if (next === doc) return
      host.commit(
        {
          type: 'setPlacementScene',
          trackId: row.id,
          clipId: target.id,
          document: parseComposition(next),
          ...(conversion
            ? { convert: { placementId: conversion.placementId, sourceId: conversion.pin.sourceId } }
            : {}),
        },
        session,
      )
    } catch (cause) {
      host.report(cause instanceof Error ? cause.message : 'This change could not be applied.')
    }
  }
  function seek(frame: number, target = clip, rate = fps) {
    if (!target) return
    host.seek(
      target.timelineStart +
        Math.max(0, Math.min(target.sourceOut - target.sourceIn - 1 / rate, frame / rate - target.sourceIn)),
    )
  }
  function select(id: string) {
    setChildSelected(true)
    selectLayer(id)
    const item = scene?.layers.find((layer) => layer.id === id) ?? scene?.groups.find((group) => group.id === id)
    if (item && (frame < item.start || frame >= item.end)) {
      host.pause()
      seek(item.start)
    }
  }
  const expand = (id: string, target = clip, doc = scene) =>
    target && setGroupExpansion((old) => {
      const next = new Set(old[target.id] ?? doc?.groups.map(group => group.id))
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return { ...old, [target.id]: next }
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
          onSelect: id => { selectLayer(id); setChildSelected(!!id) },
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
        openLayout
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
        onRemove={removeSelected}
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
  function removeSelected() {
    if (!layer && !group) return
    change(doc => mergeComposition(doc, {
      changes: layer ? [{ id: layer.id, value: null }] : [],
      ...(group ? { groups: doc.groups.filter(item => item.id !== group.id) } : {}),
    }))
    selectLayer(null)
    setChildSelected(false)
  }

  function renderRows(row: TimelineTrack, target: TimelineClip, pixelsPerSecond: number, snap: boolean) {
    const active = clip?.id === target.id && track?.id === row.id
    const doc = host.spec.timeline.scenePlacements?.[target.assetId]?.document ?? (active ? scene : undefined)
    if (!doc) return null
    const rate = doc.output.fps
    const start = Math.round(target.sourceIn * rate), end = Math.round(target.sourceOut * rate)
    const cuts = host.spec.timeline.tracks.filter(t => t.type === 'video' && !t.hidden)
      .flatMap(t => t.clips.flatMap(c => [c.timelineStart, c.timelineStart + c.sourceOut - c.sourceIn]))
      .concat(host.spec.timeline.markers?.map(marker => marker.time) ?? [])
      .map(time => Math.round((target.sourceIn + time - target.timelineStart) * rate))
      .filter(f => f >= start && f <= end)
    const readOnly = host.locked || row.locked || Boolean(target.linkGroupId && host.spec.timeline.tracks.some(
      t => t.locked && t.clips.some(c => c.linkGroupId === target.linkGroupId),
    ))
    function activate(id: string) {
      if (!active) {
        ticket.current++
        reset()
        setLoading(false)
        setOpen({ trackId: row.id, clipId: target.id })
      }
      host.select({ kind: 'clip', trackId: row.id, clipId: target.id })
      selectLayer(id)
      setChildSelected(true)
      const item = doc!.layers.find(value => value.id === id) ?? doc!.groups.find(value => value.id === id)
      const at = (target.sourceIn + host.time - target.timelineStart) * rate
      if (item && (at < Math.max(start, item.start) || at >= Math.min(end, item.end))) {
        host.pause()
        seek(item.start, target, rate)
      }
    }
    return <LayerTimeline key={target.id} scene={doc} pending={[]} loading={false}
      frame={sourceFrame(target.sourceIn + host.time - target.timelineStart, doc)}
      selected={active && childSelected ? layerId : null}
      expanded={groupExpansion[target.id] ?? new Set(doc.groups.map(item => item.id))}
      trim={null} timingPreview={active ? timing : null} startFrame={start} endFrame={end} hostCuts={cuts} readOnly={readOnly}
      inline={{ timelineStart: target.timelineStart, pixelsPerSecond, snap, label: 'Layer ' + row.name }}
      onSeek={f => seek(f, target, rate)} onSelect={activate} onExpand={id => expand(id, target, doc)}
      onVisibility={id => change(current => toggleLayerVisibility(current, id), undefined, target, row)}
      onRetry={noop} onTrimPreview={noop} onTrim={noop}
      onTimingPreview={next => {
        setTiming(next)
        if (next) host.pause()
      }}
      onTimingCommit={ranges => {
        setTiming(null)
        host.pause()
        change(current => applyTimelineTiming(current, ranges), undefined, target, row)
      }} />
  }
  return {
    enter,
    openPlaced,
    canOpen,
    timeline: { renderRows, childSelected: !!scene && childSelected,
      deleteChild: !locked && (layer || group) ? removeSelected : undefined },
    selectParent: () => setChildSelected(false),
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
