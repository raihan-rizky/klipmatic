import type { EditSpecV3, TimeRange, TimelineClip, TimelineTransition } from './types'

export function normalizedCutRanges(ranges: readonly TimeRange[], duration: number, fps: number): TimeRange[] {
  const frame = (time: number) => Math.max(0, Math.min(duration, Math.round(time * fps) / fps))
  const sorted = ranges.filter(r => Number.isFinite(r.start) && Number.isFinite(r.end))
    .map(r => ({ start: frame(r.start), end: frame(r.end) })).filter(r => r.end > r.start)
    .sort((a, b) => a.start - b.start)
  const merged: TimeRange[] = []
  for (const range of sorted) {
    const last = merged[merged.length - 1]
    if (last && range.start <= last.end + 1e-8) last.end = Math.max(last.end, range.end)
    else merged.push(range)
  }
  return merged
}

export function timeAfterCuts(time: number, cuts: readonly TimeRange[]): number {
  return Math.max(0, time - cuts.reduce((sum, cut) => sum + Math.max(0, Math.min(time, cut.end) - cut.start), 0))
}

export function removeTimeRanges(spec: EditSpecV3, ranges: TimeRange[]): EditSpecV3 {
  const { timeline } = spec
  const cuts = normalizedCutRanges(ranges, timeline.duration, spec.output.frameRate)
  if (!cuts.length) return spec
  if (timeline.tracks.some(track => track.locked && track.clips.some(clip =>
    clip.timelineStart + clip.sourceOut - clip.sourceIn > cuts[0]!.start + 1e-8))) return spec

  let removed = 0
  const retained = cuts.map((cut, i) => {
    const section = { start: i ? cuts[i - 1]!.end : 0, end: cut.start, removed }
    removed += cut.end - cut.start
    return section
  })
  retained.push({ start: cuts[cuts.length - 1]!.end, end: Infinity, removed })
  const clips = timeline.tracks.flatMap(track => track.clips)
  const ids = new Set(clips.flatMap(clip => [clip.id, clip.linkGroupId ?? '']))
  let serial = 0
  function uniqueId() {
    let id: string
    do { id = 'cut-' + ++serial } while (ids.has(id))
    ids.add(id)
    return id
  }
  const firstSections = new Map<string, number>()
  for (const clip of clips) {
    if (!clip.linkGroupId) continue
    const end = clip.timelineStart + clip.sourceOut - clip.sourceIn
    const first = retained.findIndex(section =>
      Math.min(end, section.end) - Math.max(clip.timelineStart, section.start) >= 1 / 30 - 1e-9)
    if (first >= 0) firstSections.set(clip.linkGroupId, Math.min(first, firstSections.get(clip.linkGroupId) ?? first))
  }
  const groups = new Map<string, Map<number, string>>()
  function retainedGroup(group: string, section: number) {
    if (section === firstSections.get(group)) return group
    const sections = groups.get(group) ?? new Map<number, string>()
    if (!sections.has(section)) sections.set(section, uniqueId())
    groups.set(group, sections)
    return sections.get(section)!
  }

  const edges = new Map<string, { start?: string; end?: string }>()
  const tracks = timeline.tracks.map(track => ({ ...track, clips: track.clips.flatMap(clip => {
    const start = clip.timelineStart, end = start + clip.sourceOut - clip.sourceIn
    const pieces: TimelineClip[] = []
    const edge: { start?: string; end?: string } = {}
    retained.forEach((section, index) => {
      const from = Math.max(section.start, start), to = Math.min(section.end, end)
      if (to - from < 1 / 30 - 1e-9) return
      const linkGroupId = clip.linkGroupId && retainedGroup(clip.linkGroupId, index)
      const id = pieces.length || linkGroupId !== clip.linkGroupId ? uniqueId() : clip.id
      pieces.push({ ...clip, id, timelineStart: Math.max(0, from - section.removed),
        sourceIn: clip.sourceIn + (from - start), sourceOut: clip.sourceOut - (end - to),
        ...(linkGroupId ? { linkGroupId } : {}) })
      if (Math.abs(from - start) < 1e-8) edge.start = id
      if (Math.abs(to - end) < 1e-8) edge.end = id
    })
    edges.set(clip.id, edge)
    return pieces
  }) }))
  if (!tracks.find(track => track.id === timeline.primaryTrackId)?.clips.length ||
      tracks.some(track => track.clips.length > 500)) return spec

  const transitions = timeline.transitions.flatMap((transition): TimelineTransition[] => {
    const target = transition.target
    if (target.kind === 'clip-edge') {
      const clipId = edges.get(target.clipId)?.[target.edge === 'in' ? 'start' : 'end']
      return clipId ? [{ ...transition, target: { ...target, clipId } }] : []
    }
    const fromClipId = edges.get(target.fromClipId)?.end, toClipId = edges.get(target.toClipId)?.start
    return fromClipId && toClipId ? [{ ...transition, target: { ...target, fromClipId, toClipId } }] : []
  })
  const markers = timeline.markers?.map(marker => ({ ...marker, time: timeAfterCuts(marker.time, cuts) }))
  return { ...spec, timeline: { ...timeline, tracks, transitions, markers } }
}
