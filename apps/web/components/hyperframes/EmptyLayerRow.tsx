import { Plus } from 'lucide-react'
import type { CSSProperties, RefObject } from 'react'
import styles from './layerEditor.module.css'

export function EmptyLayerRow({ onOpen, style }: { onOpen?: () => void; style?: CSSProperties }) {
  return <button type="button" className={styles.emptyLayerRow} aria-pressed="true" onClick={onOpen} style={style}>
    <Plus aria-hidden size={16} /> Empty layer
  </button>
}

export function openLayerForm(disclosure: RefObject<HTMLDetailsElement | null>) {
  if (!disclosure.current) return
  disclosure.current.open = true
  disclosure.current.querySelector('select')?.focus()
}
