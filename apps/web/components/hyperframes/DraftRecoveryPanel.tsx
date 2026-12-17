import { useState } from 'react'
import type { Composition } from '../../../../packages/hyperframes/src/layers'
import { rebaseLayerDraft, type LayerDraftRecord } from './layerDraftRecovery'
import styles from './layerEditor.module.css'

export function DraftRecoveryPanel({ drafts, review, document, version, busy, onRestore, onDiscard, onFork }: {
  drafts: LayerDraftRecord[]; review: LayerDraftRecord | null; document: Composition; version: number; busy: boolean
  onRestore: (record: LayerDraftRecord, fields?: ReadonlySet<string>) => void
  onDiscard: (record: LayerDraftRecord) => void
  onFork: (record: LayerDraftRecord, scene: Composition) => void
}) {
  const [selected, setSelected] = useState<string[]>([])
  const details = review && rebaseLayerDraft(review, document, version)
  return <div className={styles.status} aria-label="Draft recovery">
    <strong>{review?.id === 'current-conflict' ? 'Review overlapping edits'
      : drafts.length === 1 ? 'Unsaved edits on this device' : 'Choose a draft to recover'}</strong>
    {drafts.filter(record => record.id !== review?.id).map(record => <div key={record.id} className={styles.actions}>
      <span>{new Date(record.updatedAt).toLocaleString()} · {record.delta.changes.length} layer changes</span>
      <button type="button" className={styles.button} disabled={busy} onClick={() => { setSelected([]); onRestore(record) }}>Review recovered edits</button>
      <button type="button" className={styles.button} disabled={busy} onClick={() => onDiscard(record)}>Discard draft</button>
    </div>)}
    {review && details && <fieldset className={styles.inspectorNote}>
      <legend>Pick the recovered changes to apply</legend>
      <p>Select a conflict to use the recovered value.</p>
      {details.conflicts.map(conflict => <label key={conflict.key} className={styles.visibilityField}>
        <span>{conflict.label}<small>{describe(conflict.current)} → {describe(conflict.proposed)}</small></span>
        <input type="checkbox" disabled={conflict.key === 'composition'} checked={selected.includes(conflict.key)}
          onChange={event => {
            const checked = event.currentTarget.checked
            setSelected(prior => checked ? [...prior, conflict.key] : prior.filter(key => key !== conflict.key))
          }} />
      </label>)}
      <div className={styles.actions}>
        <button type="button" className={styles.primary} disabled={busy} onClick={() => onRestore(review, new Set(selected))}>Apply reviewed edits</button>
        <button type="button" className={styles.button} disabled={busy} onClick={() => onFork(review, details.fork)}>Save as new version</button>
        <button type="button" className={styles.button} disabled={busy} onClick={() => onDiscard(review)}>Discard draft</button>
      </div>
    </fieldset>}
  </div>
}

function describe(value: unknown): string {
  if (value == null) return 'Empty'
  if (Array.isArray(value)) return value.join(' · ')
  if (typeof value === 'object' && 'name' in value) return String(value.name)
  return String(value)
}
