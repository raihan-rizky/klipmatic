'use client'

import { Eye, EyeOff } from 'lucide-react'
import { useState } from 'react'
import styles from './layerEditor.module.css'

export function LayerPropertiesHeader({ kind }: { kind?: string }) {
  return <div className={styles.panelTop}><h2>Properties</h2>{kind && <span>{kind}</span>}</div>
}

export function LayerVisibilityField({ title = 'Visibility', label, description, visible, hiddenByParent, disabled, onChange }: {
  title?: string
  label: string
  description: string
  visible: boolean
  hiddenByParent?: boolean
  disabled?: boolean
  onChange: (visible: boolean) => void
}) {
  const Icon = visible && !hiddenByParent ? Eye : EyeOff
  return <label className={styles.visibilityField}>
    <Icon aria-hidden="true" size={17} />
    <span>{title}<small>{description}</small></span>
    <input type="checkbox" aria-label={label} checked={visible} disabled={disabled}
      onChange={event => onChange(event.currentTarget.checked)} />
  </label>
}

export function LayerNumericField({ label, value, min, max, step = 1, disabled, commitOnBlur, onChange, onBlur }: {
  label: string; value: number; min: number; max: number; step?: number | 'any'; disabled?: boolean; commitOnBlur?: boolean
  onChange: (value: number) => void; onBlur?: () => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  return <label className={styles.label}>{label}
    <input className={styles.field} type="number" min={min} max={max} step={step} disabled={disabled}
      value={draft ?? value} onChange={event => {
        const input = event.currentTarget
        setDraft(input.value)
        if (!commitOnBlur && input.value && input.validity.valid) onChange(input.valueAsNumber)
      }} onBlur={event => {
        const input = event.currentTarget
        if (commitOnBlur && draft !== null && input.value && input.validity.valid) onChange(input.valueAsNumber)
        setDraft(null)
        onBlur?.()
      }} onKeyDown={event => {
        if (commitOnBlur && event.key === 'Enter') {
          event.preventDefault()
          event.currentTarget.blur()
        }
      }} />
  </label>
}
