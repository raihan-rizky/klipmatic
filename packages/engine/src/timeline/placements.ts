import { parseComposition } from '../../../hyperframes/src/layers'
import type { EditSpecV3, ScenePlacement, TimelineAssetContext } from './types'

export function placementAssets(
  placements: Record<string, ScenePlacement> = {},
): Record<string, TimelineAssetContext> {
  return Object.fromEntries(
    Object.entries(placements).map(([id, { document }]) => [
      id,
      {
        id,
        mediaType: 'video',
        duration: document.output.duration,
        width: document.output.width,
        height: document.output.height,
        hasAudio: true,
      },
    ]),
  )
}
// Commands carry immutable normalized documents forward. Keep unaffected scene media sessions alive.
const normalized = new WeakSet<ScenePlacement['document']>()
export function readPlacements(value: unknown): Record<string, ScenePlacement> {
  if (value === undefined) return {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid scene placements.')
  return Object.fromEntries(
    Object.entries(value).map(([id, entry]) => {
      if (!id.startsWith('scene:') || typeof entry?.sourceId !== 'string' || !entry.sourceId)
        throw new Error('Invalid scene placement.')
      const document = normalized.has(entry.document) ? entry.document : parseComposition(entry.document)
      normalized.add(document)
      return [id, { sourceId: entry.sourceId, document }]
    }),
  )
}

/** New occurrences inherit the displayed document and get a separate editing identity. */
export function forkPlacements(before: EditSpecV3, after: EditSpecV3): EditSpecV3 {
  const placements = { ...after.timeline.scenePlacements }
  if (!Object.keys(placements).length || before === after) return after
  const prior = new Set(before.timeline.tracks.flatMap((track) => track.clips.map((clip) => clip.id)))
  const forks = new Map<string, string>()
  let next = 1
  const tracks = after.timeline.tracks.map((track) => ({
    ...track,
    clips: track.clips.map((clip) => {
      const placement = placements[clip.assetId]
      if (prior.has(clip.id) || !placement) return clip
      const key = JSON.stringify([clip.assetId, clip.linkGroupId ?? clip.id])
      let id = forks.get(key)
      if (!id) {
        do {
          id = 'scene:copy-' + next++
        } while (placements[id])
        forks.set(key, id)
        placements[id] = placement
      }
      return { ...clip, assetId: id }
    }),
  }))
  return { ...after, timeline: { ...after.timeline, tracks, scenePlacements: placements } }
}

export function linkDuplicatedSceneAudio(
  before: EditSpecV3,
  after: EditSpecV3,
  fromId: string,
  toId: string,
): EditSpecV3 {
  const source = before.timeline.tracks.find((track) => track.id === fromId)
  const copy = after.timeline.tracks.find((track) => track.id === toId)
  if (before === after || source?.type !== 'video' || !copy || !before.timeline.scenePlacements) return after
  const links = new Map<string, string>()
  const clips = copy.clips.map((clip, index) => {
    const group = source.clips[index]?.linkGroupId
    if (!group || !before.timeline.scenePlacements?.[clip.assetId]) return clip
    const linkGroupId = clip.id + ':linked'
    links.set(group, linkGroupId)
    return { ...clip, linkGroupId }
  })
  if (!links.size) return after
  if (
    after.timeline.tracks.some(
      (track) => track.type === 'audio' && track.locked && track.clips.some((c) => links.has(c.linkGroupId ?? '')),
    )
  )
    return before
  const tracks = after.timeline.tracks.map((track) => {
    if (track.id === copy.id) return { ...track, clips }
    if (track.type !== 'audio') return track
    const linked = track.clips.flatMap((clip) => {
      const group = links.get(clip.linkGroupId ?? '')
      return group ? [{ ...clip, id: group + ':' + clip.id, linkGroupId: group }] : []
    })
    return linked.length ? { ...track, clips: [...track.clips, ...linked] } : track
  })
  return { ...after, timeline: { ...after.timeline, tracks } }
}
