'use client'

import { useState } from 'react'
import {
  CLIP_STYLE_PRESETS, CLIP_VIDEO_FRAMES, clipStyleLabel, createClipStyle,
  isDeviceFrame, normalizeClipStyle, type ClipStyle, type ClipStylePresetId, type ClipVideoFrameId,
} from '@klipmatic/engine'
import { Button } from '@/components/ui/button'

interface ClipStylePanelProps {
  suggestion: { presetId: ClipStylePresetId; hook: string }
  applied?: ClipStyle
  duration: number
  auditioning: boolean
  disabled?: boolean
  onPreview: (style: ClipStyle | null) => void
  onCancel: () => void
  onApply: (style: ClipStyle | null) => void
}

const fieldClass = 'min-h-10 w-full min-w-0 rounded border border-border bg-surface-soft px-2.5 py-1.5 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-primary'
const labelClass = 'grid min-w-0 gap-1.5 text-xs font-semibold text-foreground/80'
const checkClass = 'size-4 accent-primary focus-visible:outline-2 focus-visible:outline-primary'

export function ClipStylePanel({
  suggestion, applied, duration, auditioning, disabled, onPreview, onCancel, onApply,
}: ClipStylePanelProps) {
  const base = JSON.stringify(applied)
  const defaultStyle = createClipStyle(suggestion.presetId, suggestion.hook)
  const [edited, setEdited] = useState<{ base: string | undefined; style: ClipStyle }>()
  const draft = edited && edited.base === base ? edited.style : applied ?? defaultStyle
  const isDevice = isDeviceFrame(draft.frameId)
  const usesFit = isDevice && draft.deviceFit === 'contain'
  const shownPreset = applied?.presetId
  const appliedFrame = CLIP_VIDEO_FRAMES.find(frame => frame.id === applied?.frameId)
  const summary = shownPreset ? clipStyleLabel(shownPreset) : applied ? appliedFrame?.label : 'Saran · ' + clipStyleLabel(suggestion.presetId)
  const maxLabelDuration = Math.min(30, Math.max(duration, 0.25))

  function latestLabelStart(labelDuration: number) {
    return Math.max(0, duration - Math.min(maxLabelDuration, Math.max(0.25, labelDuration)))
  }

  function prepareStyle(value: ClipStyle): ClipStyle | null {
    const style = normalizeClipStyle(value)
    if (!style?.speaker.name) return style ?? null
    return {
      ...style,
      speaker: {
        ...style.speaker,
        start: Math.min(style.speaker.start, latestLabelStart(style.speaker.duration)),
        duration: Math.min(style.speaker.duration, maxLabelDuration),
      },
    }
  }

  function change(patch: Partial<ClipStyle>) {
    const next = { ...draft, ...patch }
    setEdited({ base, style: next })
    if (auditioning) onPreview(prepareStyle(next))
  }

  function changePreset(presetId: ClipStylePresetId | null) {
    const defaultHook = defaultStyle.hook
    change({
      presetId,
      hook: presetId ? draft.hook || defaultHook : draft.hook === defaultHook ? '' : draft.hook,
      punchIn: presetId ? (draft.presetId ? draft.punchIn : true) : false,
    })
  }

  function apply(style: ClipStyle | null) {
    if (style) setEdited(undefined)
    else setEdited({ base: undefined, style: createClipStyle(null, '') })
    onApply(style)
  }

  return (
    <details
      className="group/clip-style border-t border-border bg-surface"
      onToggle={event => { if (!event.currentTarget.open && auditioning) onCancel() }}
    >
      <summary className="flex min-h-12 cursor-pointer list-none flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-2 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary [&::-webkit-details-marker]:hidden">
        <span className="flex items-center gap-2 text-sm font-bold">
          <span aria-hidden="true" className="h-3.5 w-4 rounded-[2px] border border-current" />
          <span>Gaya klip</span>
        </span>
        <span className="flex min-w-0 items-center gap-2.5 text-xs font-medium text-muted">
          {summary}
          <span aria-hidden="true" className="size-1.5 shrink-0 rotate-45 border-b border-r border-current group-open/clip-style:rotate-[225deg]" />
        </span>
      </summary>
      <fieldset disabled={disabled} className="grid min-w-0 gap-3 border-t border-border px-4 py-3">
        <div className="grid min-w-0 gap-2.5 sm:grid-cols-2">
          <label className={labelClass}>
            Gaya caption
            <select className={fieldClass} value={draft.presetId ?? ''} onChange={event => changePreset((event.target.value || null) as ClipStylePresetId | null)}>
              <option value="">Standar</option>
              {CLIP_STYLE_PRESETS.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </label>
          <label className={labelClass}>
            Bingkai video
            <select className={fieldClass} value={draft.frameId} onChange={event => change({ frameId: event.target.value as ClipVideoFrameId })}>
              {CLIP_VIDEO_FRAMES.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </label>
          {isDevice && <label className={labelClass}>
            Posisi video dalam bingkai
            <select className={fieldClass} value={draft.deviceFit} onChange={event => change({ deviceFit: event.target.value === 'cover' ? 'cover' : 'contain' })}>
              <option value="contain">Pas</option>
              <option value="cover">Isi</option>
            </select>
          </label>}
        </div>
        <div className="grid min-w-0 gap-2.5 sm:grid-cols-[minmax(0,1fr)_8rem]">
          <label className={labelClass}>
            Hook pembuka
            <input className={fieldClass} value={draft.hook} maxLength={240} onChange={event => change({ hook: event.target.value })} />
          </label>
          <label className={labelClass}>
            Durasi hook (detik)
            <input className={fieldClass} type="number" min={0.25} max={Math.min(15, Math.max(duration, 0.25))} step="0.25"
              value={Math.min(draft.hookDuration, Math.max(duration, 0.25))}
              onChange={event => { if (Number.isFinite(event.target.valueAsNumber)) change({ hookDuration: event.target.valueAsNumber }) }} />
          </label>
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          <label className="flex min-h-10 items-center gap-2">
            <input className={checkClass} type="checkbox" checked={draft.captionMotion} disabled={!draft.presetId} onChange={event => change({ captionMotion: event.target.checked })} />
            Animasi caption
          </label>
          <label className="flex min-h-10 items-center gap-2">
            <input className={checkClass} type="checkbox" checked={draft.punchIn && !usesFit} disabled={usesFit} onChange={event => change({ punchIn: event.target.checked })} />
            Zoom saat bicara
          </label>
          <label className="flex min-h-10 items-center gap-2">
            <input className={checkClass} type="checkbox" checked={draft.film} onChange={event => change({ film: event.target.checked })} />
            Efek film
          </label>
        </div>
        <details className="border-t border-border pt-1">
          <summary className="flex min-h-10 cursor-pointer items-center text-sm font-semibold focus-visible:outline-2 focus-visible:outline-primary">
            Label pembicara
          </summary>
          <div className="grid min-w-0 gap-2.5 pb-1 sm:grid-cols-2">
            <label className={labelClass}>
              Nama
              <input className={fieldClass} value={draft.speaker.name} maxLength={72}
                onChange={event => change({ speaker: { ...draft.speaker, name: event.target.value } })} />
            </label>
            <label className={labelClass}>
              Peran (opsional)
              <input className={fieldClass} value={draft.speaker.role} maxLength={96}
                onChange={event => change({ speaker: { ...draft.speaker, role: event.target.value } })} />
            </label>
            <label className={labelClass}>
              Mulai label (detik)
              <input className={fieldClass} type="number" value={draft.speaker.start} min={0} max={latestLabelStart(draft.speaker.duration)} step="0.1"
                onChange={event => { if (Number.isFinite(event.target.valueAsNumber)) change({ speaker: { ...draft.speaker, start: event.target.valueAsNumber } }) }} />
            </label>
            <label className={labelClass}>
              Durasi label (detik)
              <input className={fieldClass} type="number" value={draft.speaker.duration} min={0.25} max={maxLabelDuration} step="0.25"
                onChange={event => { if (Number.isFinite(event.target.valueAsNumber)) change({ speaker: { ...draft.speaker, duration: event.target.valueAsNumber } }) }} />
            </label>
          </div>
        </details>
        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
          {auditioning
            ? <Button type="button" variant="secondary" size="sm" onClick={onCancel}>Batalkan pratinjau</Button>
            : <Button type="button" variant="secondary" size="sm" onClick={() => onPreview(prepareStyle(draft))}>Pratinjau gaya</Button>}
          <Button type="button" size="sm" onClick={() => apply(prepareStyle(draft))}>Terapkan</Button>
          <Button type="button" variant="ghost" size="sm" disabled={!applied && !auditioning} onClick={() => apply(null)}>Tanpa gaya</Button>
        </div>
      </fieldset>
    </details>
  )
}
