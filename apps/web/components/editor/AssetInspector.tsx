'use client'

import { clipKeyTime, sampleClipTransform, type TimelineClip, type TimelineCommand, type VisualMask, type VisualTransform } from '@klipmatic/engine'
import { ChevronLeft, ChevronRight, Diamond } from 'lucide-react'
import { LayerNumericField } from '../hyperframes/LayerPropertyControls'
import styles from '../hyperframes/layerEditor.module.css'

export function AssetInspector({
  trackId,
  clip,
  onCommand,
  positionable = Boolean(clip.transform),
  primary = false,
  source,
  output,
  playhead = clip.timelineStart,
  frameRate = 30,
  onSeek,
}: {
  trackId: string
  clip: TimelineClip
  onCommand: (command: TimelineCommand) => void
  positionable?: boolean
  primary?: boolean
  source?: { width?: number | null; height?: number | null }
  output?: { width: number; height: number }
  playhead?: number
  frameRate?: number
  onSeek?: (time: number) => void
}) {
  const full = { x: 0, y: 0, width: 1, height: 1 }
  const sourceTime = clipKeyTime(clip, playhead, frameRate)
  const transform = positionable ? primary && !clip.fit ? full : sampleClipTransform(clip, sourceTime) : undefined
  const keys = (clip.keyframes ?? []).filter(key => key.sourceTime >= clip.sourceIn && key.sourceTime <= clip.sourceOut)
  const tolerance = .5 / frameRate
  const atKey = keys.some(key => Math.abs(key.sourceTime - sourceTime) <= tolerance)
  const previous = keys.filter(key => key.sourceTime < sourceTime - tolerance).at(-1)
  const next = keys.find(key => key.sourceTime > sourceTime + tolerance)
  const ratio = source?.width && source.height && output ? (source.width / source.height) / (output.width / output.height) : 1
  const fittedWidth = Math.min(1, ratio)
  const fittedHeight = Math.min(1, 1 / ratio)
  function setTransform(next: VisualTransform, fit?: 'cover' | 'contain') {
    onCommand({ type: 'updateVisualTransform', trackId, clipId: clip.id, transform: next,
      ...(clip.keyframes?.length ? { sourceTime } : {}), ...(fit && { fit }) })
  }
  function align(anchor: number) {
    if (!transform) return
    if (primary && clip.fit !== 'contain' && transform.width === 1 && transform.height === 1) {
      setTransform({ x: (1 - fittedWidth) / 2, y: (1 - fittedHeight) * anchor, width: fittedWidth, height: fittedHeight }, 'contain')
    } else {
      setTransform({ ...transform, y: (1 - transform.height) * anchor })
    }
  }

  function placeInCorner(right: boolean, bottom: boolean) {
    if (!output) return
    const side = Math.min(output.width, output.height) * .32
    const aspect = clip.mask === 'circle' || !source?.width || !source.height ? 1 : source.width / source.height
    const width = side * Math.min(1, aspect) / output.width
    const height = side / Math.max(1, aspect) / output.height
    setTransform({ x: right ? .95 - width : .05, y: bottom ? .95 - height : .05, width, height }, 'cover')
  }

  return (
    <fieldset className="space-y-4">
      <legend className="text-sm font-black">{transform ? 'Posisi layer' : 'Media clip'}</legend>
      {transform ? (
        <>
        {primary && <div className={styles.stackButtons} role="group" aria-label="Ukuran video">
          <button type="button" aria-pressed={clip.fit !== 'contain'} onClick={() => setTransform(full, 'cover')}>Isi kanvas</button>
          <button type="button" aria-pressed={clip.fit === 'contain'} onClick={() => setTransform({
            width: fittedWidth, height: fittedHeight, x: (1 - fittedWidth) / 2, y: (1 - fittedHeight) / 2,
          }, 'contain')}>Paskan video</button>
        </div>}
        <div className={styles.alignButtons} role="group" aria-label="Ratakan vertikal">
          {([['Atas', 0], ['Tengah', 0.5], ['Bawah', 1]] as const).map(([label, position]) =>
            <button key={label} type="button" onClick={() => align(position)}>{label}</button>
          )}
        </div>
        <div className={styles.fields}>
          {([
            ['x', 'Posisi X'],
            ['y', 'Posisi Y'],
            ['width', 'Lebar'],
            ['height', 'Tinggi'],
          ] as const).map(([field, label]) => (
            <LayerNumericField key={field} label={label + ' (%)'} min={field === 'x' || field === 'y' ? -100 : 5}
              max={field === 'x' || field === 'y' ? 100 : 200} step={0.1} commitOnBlur
              value={Math.round(transform[field] * 1000) / 10}
              onChange={value => setTransform({ ...transform, [field]: value / 100 })} />
          ))}
        </div>
        <LayerNumericField label="Skala proporsional (%)" min={5} max={200} step={.1} commitOnBlur
          value={Math.round(Math.max(transform.width, transform.height) * 1000) / 10}
          onChange={value => {
            const factor = Math.max(.05 / Math.min(transform.width, transform.height),
              value / (100 * Math.max(transform.width, transform.height)))
            const width = transform.width * factor, height = transform.height * factor
            setTransform({ width, height, x: transform.x + (transform.width - width) / 2,
              y: transform.y + (transform.height - height) / 2 })
          }} />
        <div className={styles.stackButtons} style={{ gridTemplateColumns: '2.25rem minmax(0,1fr) 2.25rem' }} role="group" aria-label="Keyframe posisi dan ukuran">
          <button type="button" aria-label="Keyframe sebelumnya" disabled={!previous || !onSeek}
            onClick={() => previous && onSeek?.(clip.timelineStart + previous.sourceTime - clip.sourceIn)}><ChevronLeft size={15} /></button>
          <button type="button" aria-pressed={atKey} title={atKey ? 'Hapus keyframe di sini' : 'Tambah keyframe di sini'}
            onClick={() => {
              onSeek?.(clip.timelineStart + sourceTime - clip.sourceIn)
              onCommand({ type: 'setVisualKey', trackId, clipId: clip.id, sourceTime, remove: atKey })
            }}>
            <Diamond size={13} fill={atKey ? 'currentColor' : 'none'} /> {atKey ? 'Hapus keyframe' : 'Tambah keyframe'}
          </button>
          <button type="button" aria-label="Keyframe berikutnya" disabled={!next || !onSeek}
            onClick={() => next && onSeek?.(clip.timelineStart + next.sourceTime - clip.sourceIn)}><ChevronRight size={15} /></button>
        </div>
        {keys.length === 1 && <p className="text-xs text-muted">Geser playhead lalu ubah posisi atau ukuran untuk membuat keyframe berikutnya.</p>}
        <label className="grid gap-1 text-sm font-bold">Masker video
          <select className="min-h-10 rounded border border-border bg-background px-2" value={clip.mask ?? ''}
            onChange={event => onCommand({ type: 'setVisualMask', trackId, clipId: clip.id,
              mask: (event.currentTarget.value || undefined) as VisualMask | undefined })}>
            <option value="">Tanpa masker</option><option value="circle">Lingkaran</option><option value="rounded">Sudut membulat</option>
          </select>
        </label>
        {clip.mask && output && <div className={styles.stackButtons} role="group" aria-label="Posisi picture-in-picture">
          {([['Kiri atas', false, false], ['Kanan atas', true, false], ['Kiri bawah', false, true], ['Kanan bawah', true, true]] as const)
            .map(([label, right, bottom]) => <button key={label} type="button" onClick={() => placeInCorner(right, bottom)}>{label}</button>)}
        </div>}
        </>
      ) : null}
      <label className="flex min-h-12 items-center justify-between gap-3 rounded-lg border border-border px-3 text-sm font-bold">
        Bisukan clip
        <input
          type="checkbox"
          className="size-5 accent-primary"
          checked={clip.muted}
          onChange={(event) => onCommand({
            type: 'setClipMuted',
            trackId,
            clipId: clip.id,
            muted: event.currentTarget.checked,
          })}
        />
      </label>
    </fieldset>
  )
}
