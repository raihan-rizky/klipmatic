'use client'
import { AllowanceStatus, useBalance } from './Allowance'

import { useEffect, useRef, useState } from 'react'
import { FEATURED_STARTERS, getStarter } from '@klipmatic/hyperframes/catalogue'
import { findLayerStyle } from '../../../../packages/hyperframes/src/layer-styles'
import { findMotionStyle } from '../../../../packages/hyperframes/src/motion-styles'
import { findLunaProfile } from '../../../../packages/hyperframes/src/luna-profiles'
import type { HyperframeDraft } from '@/lib/hyperframes/types'
import { EDITABLE_STARTERS, StyleGallery } from './StyleGallery'
import { StyleSample } from './StyleSample'
import { LayerStyleThumbnail } from './LayerStyleThumbnail'
import { StyleThumbnail } from './StyleThumbnail'
import { Layers, SlidersHorizontal } from 'lucide-react'
import { GenerationQualitySlider } from './GenerationQualitySlider'
import { PersonalVideoButton } from './PersonalVideoButton'
import { referenceStyleId } from '@/lib/hyperframes/types'
import styles from './hyperframes.module.css'

export function PromptComposer({ draft, files, onFiles, onChange, onSubmit, disabled, canGenerate, busy, hasRevisions, compact = false, onPersonalSubmit }: {
  draft: HyperframeDraft; files: File[]; onFiles: (files: File[]) => void; onChange: (patch: Partial<HyperframeDraft>) => void;
  onSubmit: () => void; disabled: boolean; canGenerate: boolean; busy: string | null; hasRevisions: boolean; compact?: boolean; onPersonalSubmit?: (fundingId: string) => void
}) {
  const [galleryOpen, setGalleryOpen] = useState(false)
  const [fileError, setFileError] = useState<string | null>(null)
  const [optionsOpen, setOptionsOpen] = useState(false)
  const [interactive, setInteractive] = useState(false)
  useEffect(() => setInteractive(true), [])
  const opener = useRef<HTMLButtonElement>(null)
  const starter = getStarter(draft.starterId)
  const motionStyle = findMotionStyle(draft.motionStyleId)
  const profile = findLunaProfile(draft.styleProfileId)
  const layerStyle = draft.layerStyleId ? findLayerStyle(draft.layerStyleId) : undefined
  const editableStarters = draft.generationMode === 'modules'
  const styleName = editableStarters ? ['Editable starters', layerStyle?.name].filter(Boolean).join(' · ') : profile?.name ?? motionStyle?.name ?? layerStyle?.name ?? starter?.name
  const ratio = draft.output.width === draft.output.height ? 'square' : draft.output.width > draft.output.height ? 'landscape' : 'portrait'
  const format = ratio === 'square' ? '1:1' : ratio === 'landscape' ? '16:9' : '9:16'
  const attachments = files.length + draft.assetIds.length
  const { balance, canGenerate: hasCredit } = useBalance()
  const { prompt = 4000, images = 5, imageMiB = 10, durations = [10, 15, 30] } = balance?.tier ?? {}
  const allowed = durations.includes(draft.output.duration) && draft.prompt.length <= prompt && attachments <= images
  const canSubmit = interactive && canGenerate && hasCredit && allowed && !disabled && (!compact || Boolean(draft.prompt.trim()))
  const selectStyle = (id: string | null) => {
    const motion = findMotionStyle(id)
    const catalog = findLunaProfile(id)
    if (id === EDITABLE_STARTERS) onChange({ generationMode: 'modules', motionStyleId: undefined, styleProfileId: undefined })
    else onChange({ starterId: motion || catalog ? null : id, layerStyleId: null, layerPresentation: undefined,
      generationMode: undefined, motionStyleId: motion?.id, styleProfileId: catalog?.sourceId ? catalog.id : undefined })
  }
  return <form aria-label="Buat animasi" className={compact ? `${styles.composer} ${styles.compactComposer}` : styles.composer} onSubmit={event => {
    event.preventDefault()
    if (canSubmit) onSubmit()
  }}>
    <fieldset disabled={disabled}>
      <legend>{compact ? 'Project' : 'Prompt & gaya'}</legend>
      <label htmlFor="hyperframes-prompt">{compact ? 'Project prompt' : 'Ide video'}</label>
      <textarea id="hyperframes-prompt" rows={compact ? 3 : 6} maxLength={prompt} value={draft.prompt} onChange={event => onChange({ prompt: event.target.value })} placeholder="Contoh: Video pembuka Kopi Pagi. Teks ‘Seduh hari baikmu’, warna hangat, dengan gerakan yang tenang." aria-describedby="prompt-help" />
      <div className={styles.promptMeta}><p id="prompt-help">{compact ? 'Describe the message, sequence, and motion.' : 'Ceritakan pesan, urutan, dan gerakan yang kamu inginkan.'}</p><span>{draft.prompt.length}/{prompt}</span></div>
      {draft.baseRevisionId && editableStarters && <p className={styles.muted}>Luna menambahkan starter ke timeline yang dipilih.</p>}
      {compact && <div className={styles.composerOptions}>
        <button ref={opener} type="button" className={`${styles.secondary} ${styles.selectedStyle}`} aria-haspopup="dialog" aria-expanded={galleryOpen}
          aria-label={`Style · ${styleName ?? 'Auto'}`}
          onClick={() => setGalleryOpen(true)}>
          {!editableStarters && (profile || motionStyle) ? <StyleThumbnail id={(profile ?? motionStyle)!.id} />
            : layerStyle ? <LayerStyleThumbnail id={layerStyle.id} /> : starter ? <StyleSample starter={starter} ratio={16 / 9} compact />
              : <Layers size={16} aria-hidden="true" />}
          <span>Style · {styleName ?? 'Auto'}</span>
        </button>
        <button type="button" className={`${styles.secondary} ${styles.projectSettings}`} aria-expanded={optionsOpen} aria-controls="hyperframe-options"
          onClick={() => setOptionsOpen(!optionsOpen)}>
          <SlidersHorizontal size={15} aria-hidden="true" /> Settings · {format} · {draft.output.duration}s{attachments > 0 ? ` · ${attachments} ${attachments === 1 ? 'image' : 'images'}` : ''}
        </button>
      </div>}
      <div id="hyperframe-options" hidden={compact && !optionsOpen}>
      <div className={styles.attachments}>
        <label htmlFor="hyperframes-images">{compact ? 'Images or logo (optional)' : 'Gambar atau logo (opsional)'}</label>
        <input id="hyperframes-images" type="file" accept="image/png,image/jpeg,image/webp" multiple disabled={disabled || files.length + draft.assetIds.length >= images} onChange={event => {
          const added = Array.from(event.target.files ?? [])
          event.target.value = ''
          if (added.length + files.length + draft.assetIds.length > images) { setFileError('Pilih maksimal ' + images + ' gambar.'); return }
          if (added.some(file => !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > imageMiB * 1024 * 1024 || file.size === 0)) { setFileError('Gunakan PNG, JPEG, atau WebP hingga ' + imageMiB + ' MiB per gambar.'); return }
          setFileError(null)
          onFiles([...files, ...added])
        }} />
        <p className={styles.muted}>Maksimal {images} gambar, masing-masing {imageMiB} MiB. Sebutkan penggunaannya di prompt.</p>
        {fileError && <p role="alert" className={styles.error}>{fileError}</p>}
        {(files.length > 0 || draft.assetIds.length > 0) && <ul className={styles.fileList}>
          {draft.assetIds.map((id, index) => <li key={id}><span>Gambar tersimpan {index + 1}</span><button type="button" aria-label={`Lepas gambar tersimpan ${index + 1}`} onClick={() => onChange({ assetIds: draft.assetIds.filter(assetId => assetId !== id) })}>Lepas</button></li>)}
          {files.map((file, index) => <li key={`${file.name}-${index}`}><span>{file.name}</span><button type="button" aria-label={`Lepas ${file.name}`} onClick={() => onFiles(files.filter((_, i) => i !== index))}>Lepas</button></li>)}
        </ul>}
      </div>
      {!compact && <>
        <div className={styles.sectionHeading}><h2>Gaya</h2><button ref={opener} type="button" className={styles.textLink} onClick={() => setGalleryOpen(true)}>Buka galeri gaya</button></div>
        <button type="button" className={styles.autoChoice} aria-pressed={!styleName} onClick={() => selectStyle(null)}><span><strong>Auto dari prompt</strong><small>Gaya mengikuti isi prompt.</small></span>{!styleName && <span aria-hidden="true">✓</span>}</button>
        <div className={styles.featured}>{FEATURED_STARTERS.map(id => {
          const item = getStarter(id)!
          const selected = !editableStarters && draft.starterId === id
          return <button key={id} type="button" className={styles.starterCard} aria-label={`Pakai ${item.name}`} aria-pressed={selected} onClick={() => selectStyle(id)}><StyleSample starter={item} ratio={1.7} /><span className={styles.starterName}>{item.name}{selected && <span aria-hidden="true">✓</span>}</span></button>
        })}</div>
        <p className={styles.starterSummary} aria-live="polite"><strong>{styleName ?? 'Auto dari prompt'}</strong><span>{profile?.direction ?? motionStyle?.description ?? layerStyle?.description ?? starter?.description ?? 'Palet dan tipografi mengikuti idemu.'}</span></p>
      </>}
      <div className={styles.settings}>
        <label>Format<select value={ratio} onChange={event => { const value = event.target.value; onChange({ output: { ...draft.output, width: value === 'landscape' ? 1920 : 1080, height: value === 'portrait' ? 1920 : 1080 } }) }}><option value="portrait">9:16 · Portrait</option><option value="landscape">16:9 · Landscape</option><option value="square">1:1 · Square</option></select></label>
        <label>Duration<select value={draft.output.duration} onChange={event => onChange({ output: { ...draft.output, duration: Number(event.target.value) as 10 | 15 | 30 } })}>
          {!durations.includes(draft.output.duration) && <option disabled value={draft.output.duration}>{draft.output.duration}s</option>}
          {durations.map(duration => <option key={duration} value={duration}>{duration}s</option>)}</select></label>
      </div>
      {!compact && <><label><input type="checkbox" checked={draft.refinePrompts !== false} aria-describedby="refine-prompts-help"
        onChange={event => onChange({ refinePrompts: event.target.checked })} /> Refine prompts</label>
      <p id="refine-prompts-help" className={styles.muted}>Adds style-specific detail to video and layer prompts.</p></>}
      <label><input type="checkbox" checked={draft.soundEffects !== false}
        onChange={event => onChange({ soundEffects: event.target.checked })} /> Sound effects</label>
      </div>
      {!allowed && <p role="status">Check prompt length, images and available durations before generating.</p>}
      <AllowanceStatus />
      {compact ? <div className={styles.generationControls}>
        <GenerationQualitySlider mode={draft.generationQuality ?? 'max'} onChange={generationQuality => onChange({ generationQuality })} />
        <label className={styles.refineOption}>
          <input type="checkbox" checked={draft.refinePrompts !== false} aria-describedby="refine-prompts-help"
            onChange={event => onChange({ refinePrompts: event.target.checked })} /> Refine
        </label>
        <p id="refine-prompts-help" className={styles.muted}>Adds style-specific detail before generation.</p>
        <div className={styles.generationActions} data-personal={!!onPersonalSubmit}>
          <button type="submit" className={styles.primary} disabled={!canSubmit}>{busy ?? (hasRevisions ? 'Generate new version' : 'Generate preview')}</button>
          {onPersonalSubmit && <PersonalVideoButton className={styles.secondary} styleReference={!!referenceStyleId(draft)}
            label="Generate with my API key" disabled={!interactive || !canGenerate || !allowed || !draft.prompt.trim() || disabled}
            onConfirm={onPersonalSubmit} />}
        </div>
      </div> : <button type="submit" className={styles.primary} disabled={!canSubmit}>{busy ?? (hasRevisions ? 'Buat pratinjau baru' : 'Buat pratinjau')}</button>}
    </fieldset>
    <StyleGallery open={galleryOpen} value={editableStarters ? EDITABLE_STARTERS : draft.styleProfileId ?? draft.motionStyleId ?? draft.starterId} allowEditableStarters={compact}
      onApply={selectStyle} onClose={() => setGalleryOpen(false)} returnFocus={opener} />
  </form>
}
