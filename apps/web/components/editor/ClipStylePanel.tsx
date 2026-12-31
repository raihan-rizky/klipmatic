'use client'

import { useId, useState } from 'react'
import { RotateCcw } from 'lucide-react'
import {
  CLIP_STYLE_PRESETS, CLIP_VIDEO_FRAMES, CLIP_VIDEO_LOOKS, clipStyleLabel, createClipStyle,
  isDeviceFrame, normalizeClipStyle, type ClipStyle, type ClipStylePresetId, type ClipVideoFrameId, type ClipVideoLookId, type EditSpecV3,
} from '@klipmatic/engine'
import { Button } from '@/components/ui/button'
import { ClipLookPicker } from './ClipLookPicker'
import styles from './clipWorkspace.module.css'

interface ClipStylePanelProps {
  suggestion: { presetId: ClipStylePresetId; hook: string }
  applied?: ClipStyle
  duration: number
  auditioning: boolean
  auditionStyle?: ClipStyle | null
  disabled?: boolean
  embedded?: boolean
  visible?: boolean
  video?: HTMLVideoElement | null
  spec?: EditSpecV3
  onInsertGraphic?: (id: ClipVideoLookId) => void
  onPreview: (style: ClipStyle | null) => void
  onCancel: () => void
  onApply: (style: ClipStyle | null) => void
}

const fieldClass = 'min-h-10 w-full min-w-0 rounded border border-border bg-surface-soft px-2.5 py-1.5 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-primary'
const labelClass = 'grid min-w-0 gap-1.5 text-xs font-semibold text-foreground/80'
const checkClass = 'size-4 accent-primary focus-visible:outline-2 focus-visible:outline-primary'

export function ClipStylePanel({
  suggestion, applied, duration, auditioning, auditionStyle, disabled, embedded, visible = true, video, spec,
  onInsertGraphic, onPreview, onCancel, onApply,
}: ClipStylePanelProps) {
  const base = JSON.stringify(applied)
  const descriptionId = useId()
  const defaultStyle = createClipStyle(suggestion.presetId, suggestion.hook)
  const [edited, setEdited] = useState<{ base: string | undefined; style: ClipStyle }>()
  const draft = edited && edited.base === base ? edited.style : auditionStyle ?? applied ?? defaultStyle
  const isDevice = isDeviceFrame(draft.frameId)
  const usesFit = isDevice && draft.deviceFit === 'contain'
  const shownPreset = applied?.presetId
  const currentPreset = CLIP_STYLE_PRESETS.find(preset => preset.id === draft.presetId)
  const appliedFrame = CLIP_VIDEO_FRAMES.find(frame => frame.id === applied?.frameId)
  const appliedLook = CLIP_VIDEO_LOOKS.find(look => look.id === applied?.lookId)
  const summary = appliedLook?.label ?? (shownPreset ? clipStyleLabel(shownPreset) : applied ? appliedFrame?.label : 'Saran · ' + clipStyleLabel(suggestion.presetId))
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
    const treatment = createClipStyle(presetId, '')
    change({
      presetId,
      hook: presetId ? draft.hook || defaultHook : draft.hook === defaultHook ? '' : draft.hook,
      captionMotion: treatment.captionMotion,
      punchIn: treatment.punchIn,
    })
  }

  function changeLook(lookId?: ClipVideoLookId) {
    const current = edited && edited.base === base ? edited.style : auditionStyle ?? applied ?? createClipStyle(null, '')
    const next = { ...current, lookId }
    setEdited({ base, style: next })
    onPreview(prepareStyle(next))
  }

  function apply(style: ClipStyle | null) {
    if (style) setEdited(undefined)
    else setEdited({ base: undefined, style: createClipStyle(null, '') })
    onApply(style)
  }

  const fields = (
      <fieldset disabled={disabled} className="grid min-w-0 gap-3 px-4 py-3">
        {embedded && (
          <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
            <h3 className="text-sm font-bold">Gaya klip</h3>
            <p className="text-xs text-muted">{summary}</p>
          </div>
        )}
        {visible && <ClipLookPicker value={draft.lookId} onChange={changeLook} video={video} spec={spec} />}
        {draft.lookId && <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <label className="flex min-h-10 items-center gap-2 text-sm">
            <input type="checkbox" className={checkClass} checked={draft.lookMotion !== false}
              onChange={event => change({ lookMotion: event.currentTarget.checked ? undefined : false })} />
            Animasi visual
          </label>
          {!auditioning && appliedLook?.id === draft.lookId && onInsertGraphic && (
            <Button type="button" variant="secondary" size="sm" title="Tambahkan layer yang bisa diedit di posisi playhead"
              onClick={() => onInsertGraphic(appliedLook.id)}>Sisipkan {appliedLook.graphic.toLowerCase()}</Button>
          )}
        </div>}
        {embedded && <details className="border-t border-border">
          <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold">Preset caption</summary>
          <div className={styles.styleSwatches} role="group" aria-label="Preset caption">
            {CLIP_STYLE_PRESETS.map(preset => <button key={preset.id} type="button" aria-pressed={draft.presetId === preset.id}
              className={styles.styleSwatch} data-preset={preset.id} onClick={() => changePreset(preset.id)}>
              <span aria-hidden="true">{'accent' in preset ? <>Suara <b>jernih</b></> : <>Dengar <b>ini</b></>}</span>
              <strong>{preset.label}</strong>
            </button>)}
          </div>
        </details>}
        <div className={`grid min-w-0 gap-2.5 ${embedded ? '' : 'sm:grid-cols-2'}`}>
          <div className="grid gap-1">
            <label className={labelClass}>
              Gaya caption
              <select className={fieldClass} value={draft.presetId ?? ''} aria-describedby={currentPreset ? descriptionId : undefined}
                onChange={event => changePreset((event.target.value || null) as ClipStylePresetId | null)}>
                <option value="">Standar</option>
                {CLIP_STYLE_PRESETS.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
              </select>
            </label>
            {currentPreset && <p id={descriptionId} className="text-xs text-muted">{currentPreset.description}</p>}
          </div>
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
        <div className={`grid min-w-0 gap-2.5 ${embedded ? '' : 'sm:grid-cols-[minmax(0,1fr)_8rem]'}`}>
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
            <input className={checkClass} type="checkbox" checked={draft.captionMotion && !!currentPreset?.motion} disabled={!currentPreset?.motion} onChange={event => change({ captionMotion: event.target.checked })} />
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
          <div className={`grid min-w-0 gap-2.5 pb-1 ${embedded ? '' : 'sm:grid-cols-2'}`}>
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
        <div className={`border-t border-border ${embedded ? styles.styleActions : 'flex flex-wrap items-center gap-2 pt-3'}`}>
          {auditioning
            ? <Button type="button" variant="secondary" size="sm" aria-label="Batalkan pratinjau" onClick={onCancel}>
                {embedded ? 'Batal' : 'Batalkan pratinjau'}
              </Button>
            : <Button type="button" variant="secondary" size="sm" aria-label="Pratinjau gaya" onClick={() => onPreview(prepareStyle(draft))}>
                {embedded ? 'Pratinjau' : 'Pratinjau gaya'}
              </Button>}
          <Button type="button" size="sm" onClick={() => apply(prepareStyle(draft))}>Terapkan</Button>
          <Button type="button" variant="ghost" size="sm" aria-label="Tanpa gaya" title="Hapus semua gaya klip"
            disabled={!applied && !auditioning} onClick={() => apply(null)}>
            {embedded ? <RotateCcw className="size-4" aria-hidden="true" /> : 'Tanpa gaya'}
          </Button>
        </div>
      </fieldset>
  )

  if (embedded) return fields

  return (
    <details className="group/clip-style border-t border-border bg-surface"
      onToggle={event => { if (!event.currentTarget.open && auditioning) onCancel() }}>
      <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 px-4 py-2 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary [&::-webkit-details-marker]:hidden">
        <strong className="text-sm">Gaya klip</strong>
        <span className="text-xs text-muted">{summary}</span>
      </summary>
      {fields}
    </details>
  )
}
