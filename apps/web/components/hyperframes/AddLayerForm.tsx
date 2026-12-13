'use client'

import { useId, useState, type FormEvent } from 'react'
import { LAYER_KINDS, type LayerKind } from '../../../../packages/hyperframes/src/layers'
import { layerNames } from './LayerTimeline'
import styles from './layerEditor.module.css'

export interface LayerPrompt {
  prompt: string
  kind?: LayerKind
  targetId?: string
  effectTarget?: string
  assetId?: string
  file?: File
}

export function AddLayerForm({ images, targets, onAdd, onPrompt, enabled, busy }: {
  images: Record<string, string>; targets: Array<{ id: string; name: string }>
  onAdd: (kind: LayerKind) => void; onPrompt: (input: LayerPrompt) => Promise<boolean>; enabled: boolean; busy: boolean
}) {
  const formId = useId()
  const [kind, setKind] = useState<LayerKind>('text')
  const [prompt, setPrompt] = useState('')
  const [assetId, setAssetId] = useState('')
  const [effectTarget, setEffectTarget] = useState('')
  const [file, setFile] = useState<File>()
  const imageIds = Object.keys(images)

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
    }
  }

  return <details className={styles.addBox}>
    <summary>Tambah lapisan</summary>
    <form onSubmit={event => void submit(event)} className={styles.addForm}>
      <label className={styles.label} htmlFor={formId}>Jenis lapisan<select className={styles.field} id={formId} value={kind} onChange={event => setKind(event.target.value as LayerKind)}>
        {LAYER_KINDS.map(name => <option key={name} value={name}>{layerNames[name]}</option>)}
      </select></label>
      {enabled && <>
        {kind === 'image' && <>
          {imageIds.length > 0 && <label className={styles.label}>Gambar<select className={styles.field} value={assetId} disabled={!!file} onChange={event => setAssetId(event.target.value)}>
            <option value="">Slot gambar kosong</option>{imageIds.map((id, index) => <option key={id} value={id}>Gambar {index + 1}</option>)}
          </select></label>}
          <label className={styles.label}>Unggah gambar<input type="file" className={styles.field} accept="image/png,image/jpeg,image/webp" disabled={busy}
            onChange={event => {
              setFile(event.currentTarget.files?.[0])
              event.currentTarget.value = ''
            }} /></label>
          {file && <div className={styles.actions}><span>{file.name}</span><button className={styles.button} type="button" onClick={() => setFile(undefined)}>Lepas gambar</button></div>}
        </>}
        {kind === 'effect' && targets.length > 0 && <label className={styles.label}>Target efek<select className={styles.field} value={effectTarget} onChange={event => setEffectTarget(event.target.value)}>
          <option value="">Seluruh komposisi</option>{targets.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>}
        <label className={styles.label}>Instruksi lapisan<textarea className={styles.field} maxLength={4000} value={prompt} onChange={event => setPrompt(event.target.value)} /></label>
      </>}
      <div className={styles.actions}>
        <button className={styles.button} disabled={busy} type="button" onClick={() => onAdd(kind)}>Tambah manual</button>
        {enabled && <button className={styles.primary} disabled={busy || !prompt.trim()} type="submit">Tambah dengan prompt</button>}
      </div>
    </form>
  </details>
}
