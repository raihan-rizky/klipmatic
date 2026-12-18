'use client'

import { useId, useRef, useState, type FormEvent, type RefObject } from 'react'
import { ADDABLE_LAYER_KINDS, type LayerKind } from '../../../../packages/hyperframes/src/layers'
import { layerNames } from './LayerTimeline'
import styles from './layerEditor.module.css'

export interface LayerPrompt {
  prompt: string
  kind?: LayerKind
  targetId?: string
  groupId?: string
  effectTarget?: string
  assetId?: string
  file?: File
}

export function AddLayerForm({ images, targets, onAdd, onPrompt, enabled, busy, disclosureRef }: {
  images: Record<string, string>; targets: Array<{ id: string; name: string }>
  onAdd: (kind: LayerKind) => boolean | Promise<boolean>; onPrompt: (input: LayerPrompt) => Promise<boolean>; enabled: boolean; busy: boolean
  disclosureRef?: RefObject<HTMLDetailsElement | null>
}) {
  const formId = useId()
  const localDisclosure = useRef<HTMLDetailsElement>(null)
  const disclosure = disclosureRef ?? localDisclosure
  const [kind, setKind] = useState<LayerKind>('text')
  const [prompt, setPrompt] = useState('')
  const [assetId, setAssetId] = useState('')
  const [effectTarget, setEffectTarget] = useState('')
  const [file, setFile] = useState<File>()
  const imageIds = Object.keys(images)

  function close() {
    if (!disclosure.current) return
    disclosure.current.open = false
    disclosure.current.querySelector('summary')?.focus({ preventScroll: true })
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!enabled || busy || !prompt.trim()) return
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

  return <details className={styles.addBox} ref={disclosure}>
    <summary>Add layer</summary>
    <form onSubmit={event => void submit(event)} className={styles.addForm}>
      <label className={styles.label} htmlFor={formId}>Layer type<select className={styles.field} id={formId} value={kind} onChange={event => setKind(event.target.value as LayerKind)}>
        {ADDABLE_LAYER_KINDS.map(name => <option key={name} value={name}>{layerNames[name]}</option>)}
      </select></label>
      {enabled && <>
        {kind === 'image' && <>
          {imageIds.length > 0 && <label className={styles.label}>Image<select className={styles.field} value={assetId} disabled={!!file} onChange={event => setAssetId(event.target.value)}>
            <option value="">Empty image slot</option>{imageIds.map((id, index) => <option key={id} value={id}>Image {index + 1}</option>)}
          </select></label>}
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
        <label className={styles.label}>New layer prompt<textarea className={styles.field} maxLength={4000} value={prompt} onChange={event => setPrompt(event.target.value)} /></label>
      </>}
      <div className={styles.actions}>
        <button className={styles.button} disabled={busy} type="button" onClick={() => { void Promise.resolve(onAdd(kind)).then(added => { if (added) close() }) }}>Add manually</button>
        {enabled && <button className={styles.primary} disabled={busy || !prompt.trim()} type="submit">Generate layer</button>}
      </div>
    </form>
  </details>
}
