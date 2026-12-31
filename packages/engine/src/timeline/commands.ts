import { captionColorsForPreset } from '../clipStyle'
import { forkPlacements, linkDuplicatedSceneAudio, placementAssets } from './placements'
import { normalizeEditSpecV3, timelineAssetDuration } from './normalize'
import { sampleClipTransform, updateTransformKey } from './motion'
import { removeTimeRanges } from './rangeCuts'
import { normalizeTransitions, transitionTargetKey } from './transitions'
import type {
  AssetTimelineCommand,
  EditSpecV3,
  TimelineClip,
  TimelineCommand,
  TimelineContext,
  TimelineTrack,
  TransitionCommand,
  VisualTransform,
} from './types'

function findTrack(spec: EditSpecV3, trackId: string): TimelineTrack | undefined {
  return spec.timeline.tracks.find((track) => track.id === trackId)
}

function moveClip(
  spec: EditSpecV3,
  command: Extract<TimelineCommand, { type: 'moveClip' }>,
): EditSpecV3 {
  const track = findTrack(spec, command.trackId)
  const selected = track && findClip(track, command.clipId)
  if (!track || !selected || track.locked) return spec
  const duration = selected.sourceOut - selected.sourceIn
  const primary = track.id === spec.timeline.primaryTrackId
  const requested = Number.isFinite(command.timelineStart)
    ? command.timelineStart
    : selected.timelineStart
  const timelineStart = primary
    ? Math.max(0, requested)
    : Math.min(
        Math.max(requested, 0),
        Math.max(0, spec.timeline.duration - duration),
      )
  const delta = timelineStart - selected.timelineStart
  if (Math.abs(delta) < 1e-9) return spec
  const placed = Boolean(spec.timeline.scenePlacements?.[selected.assetId])
  const targets = (primary || placed) && selected.linkGroupId ? linkedClipIds(spec, selected.linkGroupId) : new Set([selected.id])
  if (placed && spec.timeline.tracks.some(row => row.locked && row.clips.some(clip => targets.has(clip.id)))) return spec
  if (targets.size === 0) targets.add(selected.id)

  return replaceTracks(
    spec,
    spec.timeline.tracks.map((candidateTrack) => ({
      ...candidateTrack,
      clips: candidateTrack.clips.map((clip) =>
        targets.has(clip.id)
          ? { ...clip, timelineStart: Math.max(0, clip.timelineStart + delta) }
          : clip,
      ),
    })),
  )
}

function transitionCommand(
  spec: EditSpecV3,
  command: TransitionCommand,
): EditSpecV3 {
  if (command.type === 'addTransition') {
    const normalized = normalizeTransitions([command.transition], spec)[0]
    if (!normalized) return spec
    const key = transitionTargetKey(normalized.target)
    const occupied = spec.timeline.transitions.findIndex(
      (transition) => transitionTargetKey(transition.target) === key,
    )
    const transitions = occupied < 0
      ? [...spec.timeline.transitions, normalized]
      : spec.timeline.transitions.map((transition, index) =>
          index === occupied ? normalized : transition,
        )
    return {
      ...spec,
      timeline: { ...spec.timeline, transitions },
    }
  }

  if (command.type === 'updateTransition') {
    const index = spec.timeline.transitions.findIndex(
      (transition) => transition.id === command.transitionId,
    )
    if (index < 0) return spec
    const current = spec.timeline.transitions[index]!
    const normalized = normalizeTransitions([{
      ...current,
      ...command.patch,
    }], spec)[0]
    if (!normalized || JSON.stringify(normalized) === JSON.stringify(current)) {
      return spec
    }
    return {
      ...spec,
      timeline: {
        ...spec.timeline,
        transitions: spec.timeline.transitions.map((transition, candidate) =>
          candidate === index ? normalized : transition,
        ),
      },
    }
  }

  const transitions = spec.timeline.transitions.filter(
    (transition) => transition.id !== command.transitionId,
  )
  return transitions.length === spec.timeline.transitions.length
    ? spec
    : {
        ...spec,
        timeline: { ...spec.timeline, transitions },
      }
}

function findClip(track: TimelineTrack, clipId: string): TimelineClip | undefined {
  return track.clips.find((clip) => clip.id === clipId)
}

function replaceTracks(
  spec: EditSpecV3,
  tracks: TimelineTrack[],
  primaryTrackId = spec.timeline.primaryTrackId,
): EditSpecV3 {
  return {
    ...spec,
    timeline: { ...spec.timeline, primaryTrackId, tracks },
  }
}

function linkedClipIds(spec: EditSpecV3, linkGroupId?: string): Set<string> {
  if (!linkGroupId) return new Set()
  return new Set(
    spec.timeline.tracks.flatMap((track) =>
      track.clips
        .filter((clip) => clip.linkGroupId === linkGroupId)
        .map((clip) => clip.id),
    ),
  )
}

function trim(
  spec: EditSpecV3,
  command: Extract<TimelineCommand, { type: 'trimClip' }>,
  context: TimelineContext,
): EditSpecV3 {
  const track = findTrack(spec, command.trackId)
  const selected = track && findClip(track, command.clipId)
  if (!track || !selected || track.locked || !Number.isFinite(command.sourceTime)) return spec
  const sourceTime = Math.min(
    Math.max(command.sourceTime, 0),
    timelineAssetDuration(context.assets[selected.assetId], context.candidateDuration),
  )
  if (
    (command.edge === 'start' && sourceTime >= selected.sourceOut) ||
    (command.edge === 'end' && sourceTime <= selected.sourceIn)
  ) return spec

  const primary = track.id === spec.timeline.primaryTrackId
  const placed = Boolean(spec.timeline.scenePlacements?.[selected.assetId])
  const targets = (primary || placed) && selected.linkGroupId ? linkedClipIds(spec, selected.linkGroupId) : new Set([selected.id])
  if (placed && spec.timeline.tracks.some(row => row.locked && row.clips.some(clip => targets.has(clip.id)))) return spec
  const oldDuration = selected.sourceOut - selected.sourceIn
  const newDuration =
    command.edge === 'start'
      ? selected.sourceOut - sourceTime
      : sourceTime - selected.sourceIn
  const oldEnd = selected.timelineStart + oldDuration
  const delta = newDuration - oldDuration

  return replaceTracks(
    spec,
    spec.timeline.tracks.map((candidateTrack) => ({
      ...candidateTrack,
      clips: candidateTrack.clips.map((clip) => {
        if (targets.has(clip.id)) {
          return command.edge === 'start'
            ? { ...clip, sourceIn: sourceTime }
            : { ...clip, sourceOut: sourceTime }
        }
        if (primary && clip.timelineStart >= oldEnd) {
          return { ...clip, timelineStart: clip.timelineStart + delta }
        }
        return clip
      }),
    })),
  )
}

function split(
  spec: EditSpecV3,
  command: Extract<TimelineCommand, { type: 'splitClip' }>,
): EditSpecV3 {
  const track = findTrack(spec, command.trackId)
  const selected = track && findClip(track, command.clipId)
  if (!track || !selected || track.locked) return spec
  const selectedEnd =
    selected.timelineStart + selected.sourceOut - selected.sourceIn
  if (
    command.outputTime <= selected.timelineStart ||
    command.outputTime >= selectedEnd
  ) return spec

  const primary = track.id === spec.timeline.primaryTrackId
  const placed = Boolean(spec.timeline.scenePlacements?.[selected.assetId])
  const targets = (primary || placed) && selected.linkGroupId ? linkedClipIds(spec, selected.linkGroupId) : new Set([selected.id])
  if (placed && spec.timeline.tracks.some(row => row.locked && row.clips.some(clip => targets.has(clip.id)))) return spec
  const marker = Math.round(command.outputTime * 1000)
  const baseGroup = selected.linkGroupId ?? selected.id
  const leftGroup = `${baseGroup}:left@${marker}`
  const rightGroup = `${baseGroup}:right@${marker}`

  return replaceTracks(
    spec,
    spec.timeline.tracks.map((candidateTrack) => ({
      ...candidateTrack,
      clips: candidateTrack.clips.flatMap((clip) => {
        if (!targets.has(clip.id)) return [clip]
        const sourceTime =
          clip.sourceIn + command.outputTime - clip.timelineStart
        if (sourceTime <= clip.sourceIn || sourceTime >= clip.sourceOut) {
          return [clip]
        }
        return [
          { ...clip, linkGroupId: leftGroup, sourceOut: sourceTime },
          {
            ...clip,
            id: `${clip.id}:right@${marker}`,
            linkGroupId: rightGroup,
            timelineStart: command.outputTime,
            sourceIn: sourceTime,
          },
        ]
      }),
    })),
  )
}

function deleteClip(
  spec: EditSpecV3,
  command: Extract<TimelineCommand, { type: 'deleteClip' }>,
): EditSpecV3 {
  const track = findTrack(spec, command.trackId)
  const selected = track && findClip(track, command.clipId)
  if (!track || !selected || track.locked) return spec
  const primary = track.id === spec.timeline.primaryTrackId
  const placed = Boolean(spec.timeline.scenePlacements?.[selected.assetId])
  const targets = (primary || placed) && selected.linkGroupId ? linkedClipIds(spec, selected.linkGroupId) : new Set([selected.id])
  if (placed && spec.timeline.tracks.some(row => row.locked && row.clips.some(clip => targets.has(clip.id)))) return spec
  const duration = selected.sourceOut - selected.sourceIn
  const end = selected.timelineStart + duration

  return replaceTracks(
    spec,
    spec.timeline.tracks.map((candidateTrack) => ({
      ...candidateTrack,
      clips: candidateTrack.clips
        .filter((clip) => !targets.has(clip.id))
        .map((clip) =>
          primary && clip.timelineStart >= end
            ? { ...clip, timelineStart: clip.timelineStart - duration }
            : clip,
        ),
    })),
  )
}

const DEFAULT_VISUAL_TRANSFORM: VisualTransform = {
  x: 0.2,
  y: 0.2,
  width: 0.6,
  height: 0.6,
}

function nativeDuration(assetId: string, context: TimelineContext): number | null {
  const asset = context.assets[assetId]
  if (!asset) return null
  if (asset.mediaType === 'image') return 5
  return asset.duration && asset.duration > 0 ? asset.duration : null
}

function clipIdExists(spec: EditSpecV3, clipId: string): boolean {
  return spec.timeline.tracks.some((track) =>
    track.clips.some((clip) => clip.id === clipId),
  )
}

function assetCommand(
  spec: EditSpecV3,
  command: AssetTimelineCommand,
  context: TimelineContext,
): EditSpecV3 {
  if (command.type === 'insertAsset') {
    const asset = context.assets[command.assetId]
    const duration = nativeDuration(command.assetId, context)
    if (!asset || duration === null || clipIdExists(spec, command.clipId)) return spec
    const trackType = asset.mediaType === 'audio' ? 'audio' : 'video'
    const requestedStart = Number.isFinite(command.timelineStart)
      ? command.timelineStart
      : 0
    const timelineStart = Math.min(
      Math.max(requestedStart, 0),
      spec.timeline.duration,
    )
    const sourceOut = Math.min(duration, spec.timeline.duration - timelineStart)
    if (sourceOut < 1 / 30) return spec

    let tracks = [...spec.timeline.tracks]
    let target = tracks.find((track) => track.id === command.trackId)
    if (target && (target.type !== trackType || target.locked)) return spec
    if (!target) {
      target = {
        id: command.trackId,
        type: trackType,
        name: command.trackName,
        order: tracks.length,
        hidden: false,
        locked: false,
        clips: [],
      }
      tracks.push(target)
    }
    const linkGroupId = command.linkGroupId ??
      (command.linkedAudio ? `${command.clipId}:linked` : undefined)
    const visualClip: TimelineClip = {
      id: command.clipId,
      assetId: command.assetId,
      ...(linkGroupId ? { linkGroupId } : {}),
      timelineStart,
      sourceIn: 0,
      sourceOut,
      muted: false,
      ...(trackType === 'video'
        ? {
            transform: command.initialTransform ?? DEFAULT_VISUAL_TRANSFORM,
          }
        : {}),
    }
    tracks = tracks.map((track) =>
      track.id === target!.id
        ? { ...track, clips: [...track.clips, visualClip] }
        : track,
    )

    if (command.linkedAudio && asset.mediaType === 'video' && asset.hasAudio) {
      if (clipIdExists(spec, command.linkedAudio.clipId)) return spec
      let audioTrack = tracks.find((track) => track.id === command.linkedAudio!.trackId)
      if (audioTrack && (audioTrack.type !== 'audio' || audioTrack.locked)) return spec
      if (!audioTrack) {
        audioTrack = {
          id: command.linkedAudio.trackId,
          type: 'audio',
          name: command.linkedAudio.trackName,
          order: tracks.length,
          hidden: false,
          locked: false,
          clips: [],
        }
        tracks.push(audioTrack)
      }
      const audioClip: TimelineClip = {
        id: command.linkedAudio.clipId,
        assetId: command.assetId,
        linkGroupId: linkGroupId!,
        timelineStart,
        sourceIn: 0,
        sourceOut,
        muted: true,
      }
      tracks = tracks.map((track) =>
        track.id === audioTrack!.id
          ? { ...track, clips: [...track.clips, audioClip] }
          : track,
      )
    }
    return replaceTracks(spec, tracks)
  }

  if (command.type === 'updateVisualTransform') {
    const track = findTrack(spec, command.trackId)
    const clip = track && findClip(track, command.clipId)
    const asset = clip && context.assets[clip.assetId]
    if (
      !track ||
      !clip ||
      !asset ||
      track.locked ||
      track.type !== 'video' ||
      asset.mediaType === 'audio'
    ) return spec
    return replaceTracks(
      spec,
      spec.timeline.tracks.map((item) =>
        item.id === track.id
          ? {
              ...item,
              clips: item.clips.map((candidate) =>
                candidate.id === clip.id
                  ? { ...(candidate.keyframes?.length
                      ? updateTransformKey(candidate, command.sourceTime ?? candidate.sourceIn, spec.output.frameRate, command.transform)
                      : { ...candidate, transform: command.transform }), fit: command.fit ?? candidate.fit ??
                      (track.id === spec.timeline.primaryTrackId ? 'cover' : undefined) }
                  : candidate,
              ),
            }
          : item,
      ),
    )
  }

  if (command.type === 'setClipMuted') {
    const track = findTrack(spec, command.trackId)
    const clip = track && findClip(track, command.clipId)
    if (!track || !clip || track.locked) return spec
    return replaceTracks(
      spec,
      spec.timeline.tracks.map((item) =>
        item.id === track.id
          ? {
              ...item,
              clips: item.clips.map((candidate) =>
                candidate.id === clip.id
                  ? { ...candidate, muted: command.muted }
                  : candidate,
              ),
            }
          : item,
      ),
    )
  }

  const from = context.assets[command.fromAssetId]
  const to = context.assets[command.toAssetId]
  if (!from || !to || from.mediaType !== to.mediaType) return spec
  const replacementDuration = nativeDuration(command.toAssetId, context)
  if (replacementDuration === null) return spec
  let replaced = false
  const tracks = spec.timeline.tracks.map((track) => ({
    ...track,
    clips: track.clips.flatMap((clip) => {
      if (clip.assetId !== command.fromAssetId || track.locked) return [clip]
      const sourceIn = Math.min(
        clip.sourceIn,
        Math.max(0, replacementDuration - 1 / 30),
      )
      const sourceOut = Math.min(
        replacementDuration,
        Math.max(sourceIn + 1 / 30, clip.sourceOut),
      )
      replaced = true
      return [{
        ...clip,
        assetId: command.toAssetId,
        sourceIn,
        sourceOut,
      }]
    }),
  }))
  return replaced ? replaceTracks(spec, tracks) : spec
}

function simpleTrackCommand(
  spec: EditSpecV3,
  command: Exclude<
    TimelineCommand,
    | { type: 'trimClip' }
    | { type: 'splitClip' }
    | { type: 'deleteClip' }
    | { type: 'moveClip' }
    | { type: 'updateCrop' }
    | { type: 'setReframe' }
    | { type: 'updateCaptions' }
    | { type: 'setClipStyle' }
    | AssetTimelineCommand
    | TransitionCommand
  >,
): EditSpecV3 {
  const track = 'trackId' in command
    ? findTrack(spec, command.trackId)
    : undefined
  if (track?.locked && command.type !== 'setTrackLocked') return spec

  if (command.type === 'addTrack') {
    if (spec.timeline.tracks.some((item) => item.id === command.id)) return spec
    return replaceTracks(spec, [...spec.timeline.tracks, {
      id: command.id,
      type: command.trackType,
      name: command.name,
      order: spec.timeline.tracks.length,
      hidden: false,
      locked: false,
      clips: [],
    }])
  }
  if (command.type === 'deleteTrack' && track) {
    const videos = spec.timeline.tracks.filter((item) => item.type === 'video')
    if (track.type === 'video' && videos.length === 1) return spec
    const tracks = spec.timeline.tracks.filter((item) => item.id !== track.id)
    const primaryTrackId =
      track.id === spec.timeline.primaryTrackId
        ? tracks.find((item) => item.type === 'video')!.id
        : spec.timeline.primaryTrackId
    return replaceTracks(spec, tracks, primaryTrackId)
  }
  if (command.type === 'setPrimaryTrack' && track?.type === 'video') {
    return replaceTracks(spec, spec.timeline.tracks, track.id)
  }
  if (command.type === 'reorderTrack' && track) {
    if (!Number.isFinite(command.order)) return spec
    const tracks = [...spec.timeline.tracks].sort((a, b) => a.order - b.order)
    const from = tracks.findIndex(item => item.id === track.id)
    const to = Math.max(0, Math.min(tracks.length - 1, Math.round(command.order)))
    if (from === to) return spec
    tracks.splice(from, 1)
    tracks.splice(to, 0, track)
    return replaceTracks(spec, tracks.map((item, order) => ({ ...item, order })))
  }
  if (command.type === 'duplicateTrack' && track) {
    if (spec.timeline.tracks.some((item) => item.id === command.newTrackId)) return spec
    return replaceTracks(spec, [...spec.timeline.tracks, {
      ...track,
      id: command.newTrackId,
      name: `${track.name} copy`,
      order: spec.timeline.tracks.length,
      clips: track.clips.map((clip, index) => ({
        ...clip,
        id: command.clipIds[index] ?? `${command.newTrackId}:clip-${index + 1}`,
        linkGroupId: undefined,
      })),
    }])
  }

  const tracks = spec.timeline.tracks.map((item) => {
    if (!track || item.id !== track.id) return item
    if (command.type === 'renameTrack') return { ...item, name: command.name }
    if (command.type === 'setTrackHidden') return { ...item, hidden: command.hidden }
    if (command.type === 'setTrackLocked') return { ...item, locked: command.locked }
    return item
  })
  return replaceTracks(spec, tracks)
}

export function applyTimelineCommand(
  spec: EditSpecV3,
  command: TimelineCommand,
  context: TimelineContext,
): EditSpecV3 {
  if (spec.timeline.scenePlacements) context = { ...context, assets: { ...context.assets, ...placementAssets(spec.timeline.scenePlacements) } }
  if (command.type === 'insertScenePlacement') {
    const { placementId, placement, inFrame, outFrame } = command
    if (!placementId.startsWith('scene:') || context.assets[placementId]) return spec
    const { duration, fps } = placement.document.output
    if (!Number.isInteger(inFrame) || !Number.isInteger(outFrame) || inFrame < 0 || outFrame > duration * fps || outFrame <= inFrame) return spec
    const withSource = { ...context, assets: { ...context.assets, ...placementAssets({ [placementId]: placement }) } }
    let inserted = assetCommand(spec, { ...command, type: 'insertAsset', assetId: placementId }, withSource)
    if (inserted === spec) return spec
    if (command.behindVideo && !findTrack(spec, command.trackId)) {
      inserted = simpleTrackCommand(inserted, { type: 'reorderTrack', trackId: command.trackId, order: 0 })
    }
    const tracks = inserted.timeline.tracks.map(track => ({ ...track, clips: track.clips.map(clip =>
      clip.assetId === placementId ? { ...clip, sourceIn: inFrame / fps,
        sourceOut: Math.min(outFrame / fps, inFrame / fps + clip.sourceOut), muted: false } : clip) }))
    return normalizeEditSpecV3({ ...inserted, timeline: { ...inserted.timeline, tracks,
      scenePlacements: { ...spec.timeline.scenePlacements, [placementId]: placement } } }, context)
  }
  if (command.type === 'setPlacementScene') {
    const track = findTrack(spec, command.trackId)
    const clip = track && findClip(track, command.clipId)
    if (!track || track.locked || track.type !== 'video' || !clip) return spec
    const existing = spec.timeline.scenePlacements?.[clip.assetId]
    const id = existing ? clip.assetId : command.convert?.placementId
    const sourceId = existing?.sourceId ?? command.convert?.sourceId
    if (!id || !sourceId || (!existing && context.assets[id])) return spec
    const linked = (item: TimelineClip) => item.id === clip.id || Boolean(clip.linkGroupId && item.linkGroupId === clip.linkGroupId && item.assetId === clip.assetId)
    if (spec.timeline.tracks.some(row => row.locked && row.clips.some(linked))) return spec
    const tracks = existing ? spec.timeline.tracks : spec.timeline.tracks.map(row => ({ ...row,
      clips: row.clips.map(item => linked(item) ? { ...item, assetId: id } : item) }))
    return normalizeEditSpecV3({ ...spec, timeline: { ...spec.timeline, tracks, scenePlacements: { ...spec.timeline.scenePlacements,
      [id]: { sourceId, document: command.document } } } }, context)
  }
  let changed: EditSpecV3
  if (command.type === 'removeTimeRanges') changed = removeTimeRanges(spec, command.ranges)
  else if (command.type === 'setMarker' || command.type === 'deleteMarker') {
    const markers = spec.timeline.markers ?? []
    const id = command.type === 'setMarker' ? command.marker.id : command.id
    const remaining = markers.filter(marker => marker.id !== id)
    if (command.type === 'setMarker') {
      if (!command.marker.name.trim() || !Number.isFinite(command.marker.time)) return spec
      remaining.push({ ...command.marker, time: Math.round(command.marker.time * spec.output.frameRate) / spec.output.frameRate })
    } else if (remaining.length === markers.length) return spec
    changed = { ...spec, timeline: { ...spec.timeline, markers: remaining } }
  } else if (command.type === 'setVisualKey' || command.type === 'setVisualMask') {
    const track = findTrack(spec, command.trackId)
    const clip = track && findClip(track, command.clipId)
    if (!clip || !track || track.type !== 'video' || track.locked) return spec
    let next: TimelineClip
    if (command.type === 'setVisualMask') next = { ...clip, mask: command.mask }
    else {
      if (!Number.isFinite(command.sourceTime)) return spec
      const transform = track.id === spec.timeline.primaryTrackId && !clip.fit
        ? { x: 0, y: 0, width: 1, height: 1 } : sampleClipTransform(clip, command.sourceTime)
      next = updateTransformKey(clip, command.sourceTime, spec.output.frameRate, command.remove ? undefined : transform)
      if (track.id === spec.timeline.primaryTrackId) next.fit ??= 'cover'
    }
    changed = replaceTracks(spec, spec.timeline.tracks.map(row => row !== track ? row : {
      ...row, clips: row.clips.map(item => item.id === clip.id ? next : item),
    }))
  } else if (command.type === 'trimClip') changed = trim(spec, command, context)
  else if (command.type === 'splitClip') changed = split(spec, command)
  else if (command.type === 'deleteClip') changed = deleteClip(spec, command)
  else if (command.type === 'moveClip') changed = moveClip(spec, command)
  else if (command.type === 'updateCrop') {
    changed = { ...spec, crop: { ...spec.crop, ...command.crop } }
  } else if (command.type === 'setReframe') {
    const next = normalizeEditSpecV3({ ...spec, reframe: command.reframe }, context)
    if (command.reframe && !next.reframe) return spec
    return JSON.stringify(next.reframe) === JSON.stringify(spec.reframe) ? spec : next
  } else if (command.type === 'updateCaptions') {
    changed = { ...spec, captions: { ...spec.captions, ...command.captions } }
  } else if (command.type === 'setClipStyle') {
    const next = normalizeEditSpecV3({ ...spec, clipStyle: command.style }, context)
    if (JSON.stringify(next.clipStyle) === JSON.stringify(spec.clipStyle)) return spec
    return { ...next, captions: captionColorsForPreset(next.captions, spec.clipStyle?.presetId, next.clipStyle?.presetId) }
  } else if (
    command.type === 'insertAsset' ||
    command.type === 'updateVisualTransform' ||
    command.type === 'setClipMuted' ||
    command.type === 'replaceAsset'
  ) {
    changed = assetCommand(spec, command, context)
  } else if (
    command.type === 'addTransition' ||
    command.type === 'updateTransition' ||
    command.type === 'deleteTransition'
  ) {
    changed = transitionCommand(spec, command)
  } else {
    changed = simpleTrackCommand(spec, command)
  }
  if (command.type === 'duplicateTrack') changed = linkDuplicatedSceneAudio(spec, changed, command.trackId, command.newTrackId)
  if (command.type === 'duplicateTrack' || command.type === 'splitClip' || command.type === 'removeTimeRanges') changed = forkPlacements(spec, changed)
  return changed === spec ? spec : normalizeEditSpecV3(changed, context)
}
