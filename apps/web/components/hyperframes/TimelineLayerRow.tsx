import type { ReactNode } from 'react'
import styles from './layerEditor.module.css'

export function TimelineLayerLabel({ name, detail, selected, onSelect, label, leading, status, className, children }: {
  name: string
  detail: ReactNode
  selected: boolean
  onSelect: () => void
  label?: string
  leading?: ReactNode
  status?: ReactNode
  className?: string
  children?: ReactNode
}) {
  return <div data-pinned-label className={[styles.trackLabel, className].filter(Boolean).join(' ')}>
    {leading}
    <div className={styles.trackIdentity}>
      <button type="button" className={styles.trackSelect} data-select-layer
        aria-label={label} aria-pressed={selected} onClick={onSelect}>
        <strong>{name}</strong><span>{detail}</span>
      </button>
      {status}
    </div>
    {children}
  </div>
}

export function TimelineLayerBlock({ kind, selected, state = 'ready', generating, children }: {
  kind: string
  selected: boolean
  state?: 'ready' | 'pending' | 'failed'
  generating?: boolean
  children: ReactNode
}) {
  const className = state === 'failed' ? styles.failedBlock : state === 'pending' ? styles.pendingBlock : styles.layerBlock
  return <span className={className} data-kind={kind} data-selected={selected || undefined}
    data-generating={generating || undefined} aria-hidden="true"><span>{children}</span></span>
}
