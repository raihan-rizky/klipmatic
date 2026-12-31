'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { buildAudioSchedule, type EditSpecV3, type TimeRange } from '@klipmatic/engine'
import type { ResolvedMediaAsset } from '@/lib/clipTypes'
import { readTimelinePreview, type TimelineMediaPreview } from '@/lib/timelineMediaPreview'

type Pause = TimeRange & { clipId: string; selected: boolean; wholeClip: boolean }
type Settings = { thresholdDb: number; minimum: number; keep: number }
type Scan = { key: string; busy: boolean; pauses: Pause[]; message: string }

function findPauses(preview: Extract<TimelineMediaPreview, { kind: 'audio' }>, source: TimeRange,
  settings: Settings): { silent: boolean; ranges: TimeRange[] } {
  const limit = 10 ** (settings.thresholdDb / 20)
  const step = (preview.end - preview.start) / preview.peaks.length
  const first = Math.max(0, Math.floor((source.start - preview.start) / step))
  const last = Math.min(preview.peaks.length, Math.ceil((source.end - preview.start) / step))
  const ranges: TimeRange[] = []
  let quietFrom: number | undefined
  let audible = false
  function finish(at: number) {
    if (quietFrom !== undefined && at - quietFrom >= settings.minimum && at - quietFrom > settings.keep) {
      ranges.push({ start: quietFrom + settings.keep / 2, end: at - settings.keep / 2 })
    }
    quietFrom = undefined
  }
  for (let i = first; i < last; i++) {
    const at = Math.max(source.start, preview.start + i * step)
    if (preview.peaks[i]! <= limit) quietFrom ??= at
    else { audible = true; finish(at) }
  }
  finish(source.end)
  return { silent: !audible, ranges }
}

export function usePauseReview(spec: EditSpecV3, assets: ResolvedMediaAsset[]) {
  const [settings, setSettings] = useState<Settings>({ thresholdDb: -38, minimum: .65, keep: .2 })
  const [trackId, setTrackId] = useState('')
  const [scan, setScan] = useState<Scan | null>(null)
  const controller = useRef<AbortController | null>(null)
  const audioTracks = useMemo(() => spec.timeline.tracks.filter(track =>
    track.type === 'audio' && !track.hidden && track.clips.some(clip => !clip.muted)), [spec.timeline.tracks])
  const sources = useMemo(() => {
    const primary = spec.timeline.tracks.find(track => track.id === spec.timeline.primaryTrackId)
    const linked = new Set(primary?.clips.map(clip => clip.linkGroupId).filter(Boolean))
    const assetIds = new Set(primary?.clips.map(clip => clip.assetId))
    const mainIds = new Set(spec.timeline.tracks.flatMap(track => track.clips.filter(clip =>
      assetIds.has(clip.assetId) || (clip.linkGroupId && linked.has(clip.linkGroupId))).map(clip => clip.id)))
    const audio = buildAudioSchedule(spec)
    const main = audio.filter(item => mainIds.has(item.clipId))
    const chosen = trackId ? audio.filter(item => item.trackId === trackId)
      : main.length ? main : audio.filter(item => item.trackId === audio[0]?.trackId)
    return chosen.map(item => {
      const asset = assets.find(asset => asset.id === item.assetId)
      return { ...item, url: asset?.hasAudio && !asset.scene ? asset.url : null }
    })
  }, [assets, spec, trackId])
  const key = useMemo(() => JSON.stringify([sources, settings, spec.output.frameRate]), [sources, settings, spec.output.frameRate])
  useEffect(() => {
    setScan(previous => previous?.key === key ? previous : null)
    return () => { controller.current?.abort() }
  }, [key])
  const current = scan?.key === key ? scan : null
  async function analyze() {
    controller.current?.abort()
    const run = new AbortController()
    controller.current = run
    setScan({ key, busy: true, pauses: [], message: 'Membaca gelombang audio…' })
    const pauses: Pause[] = []
    let failed = 0, silent = 0
    for (const item of sources) {
      if (run.signal.aborted) return
      if (!item.url) { failed++; continue }
      try {
        const preview = await readTimelinePreview(item.url, 'audio', item.sourceIn, item.sourceOut, run.signal)
        if (preview.kind !== 'audio') { failed++; continue }
        const result = findPauses(preview, { start: item.sourceIn, end: item.sourceOut }, settings)
        for (const range of result.ranges) {
          const frame = (sourceTime: number) => Math.round((item.outputStart + sourceTime - item.sourceIn) * spec.output.frameRate) / spec.output.frameRate
          const start = frame(range.start), end = frame(range.end)
          if (end <= start || sources.some(other => other.clipId !== item.clipId && other.outputStart < end &&
              other.outputStart + other.sourceOut - other.sourceIn > start)) continue
          if (result.silent) silent++
          pauses.push({ clipId: item.clipId, start, end, selected: !result.silent, wholeClip: result.silent })
        }
      } catch { if (run.signal.aborted) return; failed++ }
    }
    if (run.signal.aborted) return
    const summary = pauses.length ? pauses.length + ' jeda ditemukan.' : 'Tidak ada jeda yang bisa dipendekkan.'
    setScan({ key, busy: false, pauses: pauses.sort((a, b) => a.start - b.start),
      message: [sources.length ? summary : 'Belum ada audio aktif.', failed ? failed + ' klip gagal dibaca.' : '',
        silent ? 'Pilih klip senyap penuh untuk ikut memendekkannya.' : ''].filter(Boolean).join(' ') })
  }
  return { settings, setSettings, trackId, setTrackId, audioTracks, analyze,
    busy: current?.busy ?? false, message: current?.message, pauses: current?.pauses ?? [],
    toggle(index: number) {
      setScan(previous => previous?.key === key ? { ...previous,
        pauses: previous.pauses.map((range, i) => i === index ? { ...range, selected: !range.selected } : range) } : previous)
    },
  }
}
