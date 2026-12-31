'use client'
import { useBalance, AllowanceStatus } from './Allowance'

import { useId, useRef, useState, type FormEvent, type RefObject } from 'react'
import { ADDABLE_LAYER_KINDS, type VisualLayerKind } from '../../../../packages/hyperframes/src/layers'
import { SOUND_CATALOG } from '../../../../packages/hyperframes/src/sound-catalog'
import { GRAPHIC_ACCENTS, type GraphicAccent } from '../../../../packages/hyperframes/src/graphic-accents'
import { layerNames } from './LayerTimeline'
import styles from './layerEditor.module.css'

export interface LayerPrompt {
  prompt: string
  kind?: VisualLayerKind
  targetId?: string
  groupId?: string
  effectTarget?: string
  assetId?: string
  file?: File
}

const soundCategories = [...new Set(SOUND_CATALOG.map(sound => sound.category))].sort()

export function AddLayerForm({ images, targets, onAdd, onPrompt, onSound, onImage, enabled = false, busy, disclosureRef, promptBusy,
  promptKinds = ADDABLE_LAYER_KINDS, promptPlaceholder }: {
  images: Record<string, string>; targets: Array<{ id: string; name: string }>
  onAdd: (kind: VisualLayerKind, graphic?: GraphicAccent) => boolean | Promise<boolean>; onPrompt?: (input: LayerPrompt) => Promise<boolean>
  onSound?: (soundId: string) => boolean | Promise<boolean>; enabled?: boolean; busy: boolean
  onImage?: (assetId: string) => boolean | Promise<boolean>
  disclosureRef?: RefObject<HTMLDetailsElement | null>
  promptBusy?: boolean
  promptKinds?: readonly VisualLayerKind[]
  promptPlaceholder?: string
}) {
  const formId = useId()
  const localDisclosure = useRef<HTMLDetailsElement>(null)
  const { balance, canPrompt } = useBalance()
  const manual = balance?.tier.manual !== false
  const disclosure = disclosureRef ?? localDisclosure
  const [kind, setKind] = useState<VisualLayerKind | 'sound' | 'graphic'>('text')
  const [graphic, setGraphic] = useState<GraphicAccent>('ring')
  const [prompt, setPrompt] = useState('')
  const [assetId, setAssetId] = useState('')
  const [effectTarget, setEffectTarget] = useState('')
  const [file, setFile] = useState<File>()
  const imageIds = Object.keys(images)
  const [soundId, setSoundId] = useState('')
  const [category, setCategory] = useState('')
  const [query, setQuery] = useState('')
  const soundMatches = kind === 'sound' ? SOUND_CATALOG.filter(sound =>
    (!category || sound.category === category) && `${sound.name} ${sound.group}`.toLowerCase().includes(query.trim().toLowerCase())) : []
  const matchingSoundId = soundMatches.some(sound => sound.id === soundId) ? soundId : ''
  const showPrompt = kind !== 'sound' && kind !== 'graphic' && enabled && !!onPrompt && promptKinds.includes(kind)

  function close() {
    if (!disclosure.current) return
    disclosure.current.open = false
    disclosure.current.querySelector('summary')?.focus({ preventScroll: true })
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    if (kind === 'graphic') {
      if (manual && await onAdd('shape', graphic)) close()
      return
    }
    if (kind === 'sound') {
      if (matchingSoundId && await onSound?.(matchingSoundId)) close()
      return
    }
    if (!showPrompt || !onPrompt || !canPrompt || promptBusy || !prompt.trim()) return
    const sent = await onPrompt({
      kind,
      prompt,
      assetId: kind === 'image' && !file ? assetId || undefined : undefined,
      effectTarget: kind === 'effect' ? effectTarget || undefined : undefined,
      file: kind === 'image' ? file : undefined,
    })
    if (sent) {
      setPrompt(current => current === prompt ? '' : current)
      setFile(current => current === file ? undefined : current)
      close()
    }
  }

  async function addManually() {
    if (kind === 'sound' || kind === 'graphic' || !manual || busy) return
    const added = kind === 'image' && onImage ? assetId && await onImage(assetId) : await onAdd(kind)
    if (added) close()
  }

  return <details className={styles.addBox} ref={disclosure}>
    <summary>Add layer</summary>
    <form onSubmit={event => void submit(event)} className={styles.addForm}>
      <label className={styles.label} htmlFor={formId}>Layer type<select className={styles.field} id={formId} value={kind} onChange={event => setKind(event.target.value as typeof kind)}>
        {ADDABLE_LAYER_KINDS.map(name => <option key={name} value={name}>{layerNames[name]}</option>)}
        <option value="graphic">Motion graphic</option>
        {onSound && <option value="sound">Sound effect</option>}
      </select></label>
      {kind === 'graphic' && <>
        <label className={styles.label}>Graphic style<select className={styles.field} value={graphic}
          onChange={event => setGraphic(event.target.value as GraphicAccent)}>
          {GRAPHIC_ACCENTS.map(preset => <option key={preset.id} value={preset.id}>{preset.name}</option>)}
        </select></label>
        <button type="submit" className={styles.primary} disabled={!manual || busy}>Add motion graphic</button>
      </>}
      {kind === 'sound' && <>
        <label className={styles.label}>Search sounds<input type="search" className={styles.field} value={query} onChange={event => setQuery(event.target.value)} /></label>
        <label className={styles.label}>Category<select className={styles.field} value={category} onChange={event => setCategory(event.target.value)}>
          <option value="">All categories</option>{soundCategories.map(value => <option key={value}>{value}</option>)}
        </select></label>
        <label className={styles.label}>Sound effect<select className={styles.field} value={matchingSoundId} onChange={event => setSoundId(event.target.value)}>
          <option value="">{soundMatches.length ? 'Choose a sound' : 'No matching sounds'}</option>
          {soundMatches.map(sound => <option key={sound.id} value={sound.id}>{sound.name}</option>)}
        </select></label>
        <button className={styles.primary} type="submit" disabled={!manual || busy || !matchingSoundId}>Add sound effect</button>
      </>}
      {kind === 'image' && (onImage || (enabled && onPrompt)) && imageIds.length > 0 &&
        <label className={styles.label}>Image<select className={styles.field} value={assetId} disabled={!!file || busy} onChange={event => setAssetId(event.target.value)}>
          <option value="">{onImage ? 'Choose an image' : 'Empty image slot'}</option>
          {imageIds.map((id, index) => <option key={id} value={id}>{onImage ? images[id] : `Image ${index + 1}`}</option>)}
        </select></label>}
      {showPrompt && <>
        {kind === 'image' && <>
          <label className={styles.label}>Upload image<input type="file" className={styles.field} accept="image/png,image/jpeg,image/webp" disabled={busy}
            onChange={event => {
              setFile(event.currentTarget.files?.[0])
              event.currentTarget.value = ''
            }} /></label>
          {file && <div className={styles.actions}><span>{file.name}</span><button className={styles.button} type="button" onClick={() => setFile(undefined)}>Remove image</button></div>}
        </>}
        {kind === 'effect' && targets.length > 0 && <label className={styles.label}>Effect target<select className={styles.field} value={effectTarget} onChange={event => setEffectTarget(event.target.value)}>
          <option value="">Entire composition</option>{targets.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>}
        <label className={styles.label}>New layer prompt<textarea className={styles.field} maxLength={balance?.tier.layerPrompt ?? 4000}
          placeholder={promptPlaceholder} value={prompt} onChange={event => setPrompt(event.target.value)} /></label>
        <AllowanceStatus layer />
      </>}
      {kind !== 'sound' && kind !== 'graphic' && <div className={styles.actions}>
        <button className={styles.button} disabled={!manual || busy || (kind === 'image' && !!onImage && !Object.hasOwn(images, assetId))}
          type="button" onClick={() => void addManually()}>Add manually</button>
        {showPrompt && <button className={styles.primary} disabled={!canPrompt || busy || promptBusy || !prompt.trim()} type="submit">
          {promptBusy ? 'Generating layer…' : 'Generate layer'}
        </button>}
      </div>}
    </form>
  </details>
}
