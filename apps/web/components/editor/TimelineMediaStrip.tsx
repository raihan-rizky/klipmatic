'use client'

import { memo, useEffect, useMemo, useState } from 'react'
import type { ResolvedMediaAsset } from '@/lib/clipTypes'
import { readTimelinePreview, type TimelineMediaPreview } from '@/lib/timelineMediaPreview'
import styles from '../hyperframes/layerEditor.module.css'

function Waveform({ preview, start, end, width }: {
  preview: Extract<TimelineMediaPreview, { kind: 'audio' }>; start: number; end: number; width: number
}) {
  const columns = Math.max(1, Math.min(1800, Math.round(width / 2)))
  const path = useMemo(() => {
    const scale = preview.peaks.length / (preview.end - preview.start)
    const bars: string[] = []
    for (let i = 0; i < columns; i++) {
      const first = Math.floor((start - preview.start + i / columns * (end - start)) * scale)
      const last = Math.ceil((start - preview.start + (i + 1) / columns * (end - start)) * scale)
      let peak = 0
      for (let j = Math.max(0, first); j < Math.min(last, preview.peaks.length); j++) peak = Math.max(peak, preview.peaks[j]!)
      const height = Math.min(14, Math.sqrt(peak) * 14)
      if (height > .1) bars.push('M' + (i + .5) + ' ' + (16 - height).toFixed(1) + 'v' + (height * 2).toFixed(1))
    }
    return bars.join('')
  }, [columns, end, preview, start])
  return <svg viewBox={'0 0 ' + columns + ' 32'} preserveAspectRatio="none" aria-hidden="true">
    <path d={'M0 16h' + columns} stroke="currentColor" opacity=".6" vectorEffect="non-scaling-stroke" />
    <path d={path} stroke="currentColor" strokeWidth=".8" />
  </svg>
}

export const TimelineMediaStrip = memo(function TimelineMediaStrip({ asset, kind, sourceIn, sourceOut, rangeIn, rangeOut, pixelsPerSecond }: {
  asset: ResolvedMediaAsset; kind: 'video' | 'audio'; sourceIn: number; sourceOut: number
  rangeIn: number; rangeOut: number; pixelsPerSecond: number
}) {
  const [preview, setPreview] = useState<TimelineMediaPreview | null>(null)
  const image = kind === 'video' && asset.mediaType === 'image'
  const url = asset.url
  useEffect(() => {
    if (!url || image || (kind === 'audio' && !asset.hasAudio)) return
    const abort = new AbortController()
    readTimelinePreview(url, kind, rangeIn, rangeOut, abort.signal).then(result => {
      if (!abort.signal.aborted) setPreview(result)
    }).catch(() => { if (!abort.signal.aborted) setPreview(null) })
    return () => abort.abort()
  }, [asset.hasAudio, image, kind, rangeIn, rangeOut, url])
  if (!url || (!image && !preview)) return null
  const width = pixelsPerSecond * (sourceOut - sourceIn)
  const count = Math.max(1, Math.min(80, Math.ceil(width / 56)))
  return <span className={styles.mediaStrip} data-media-preview={kind}>
    {preview?.kind === 'audio' ? <Waveform preview={preview} start={sourceIn} end={sourceOut} width={width} /> :
      Array.from({ length: count }, (_, i) => {
        const at = sourceIn + (i + .5) / count * (sourceOut - sourceIn)
        const src = preview?.kind === 'video' ? preview.frames[Math.max(0, Math.min(preview.frames.length - 1,
          Math.floor((at - preview.start) / (preview.end - preview.start) * preview.frames.length)))] : url
        return <img key={i} src={src} alt="" draggable={false} />
      })}
  </span>
})
