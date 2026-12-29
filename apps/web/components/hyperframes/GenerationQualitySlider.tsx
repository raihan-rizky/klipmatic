'use client'

import { useId, type CSSProperties } from 'react'
import { GENERATION_QUALITIES, type GenerationQuality } from '@/lib/hyperframes/types'
import styles from './hyperframes.module.css'

const generationModes = {
  low: { label: 'Low', hint: 'Fastest. Simpler scenes and basic motion.' },
  medium: { label: 'Medium', hint: 'Balanced detail with gentle entrances.' },
  high: { label: 'High', hint: 'More detailed shots with stronger reveals and a soft glow.' },
  max: { label: 'Max', hint: 'Spring motion, brighter glow and looping particles. Can take an hour or more.' },
} satisfies Record<GenerationQuality, { label: string; hint: string }>

export function GenerationQualitySlider({ mode, onChange }: {
  mode: GenerationQuality; onChange: (mode: GenerationQuality) => void
}) {
  const modeSlider = useId()
  const modeHelp = useId()
  const modeIndex = GENERATION_QUALITIES.indexOf(mode)
  const maxModeIndex = GENERATION_QUALITIES.length - 1

  return <div className={styles.modeControl} data-mode={mode}>
    <label htmlFor={modeSlider}>Generation mode</label>
    <div className={styles.modeRail}>
      <input id={modeSlider} className={styles.modeSlider} type="range" min={0} max={maxModeIndex} step={1}
        value={modeIndex} aria-valuetext={generationModes[mode].label} aria-describedby={modeHelp}
        style={{ '--mode-fill': `${modeIndex / maxModeIndex * 100}%` } as CSSProperties}
        onChange={event => onChange(GENERATION_QUALITIES[event.currentTarget.valueAsNumber] ?? mode)} />
    </div>
    <div className={styles.modeStops} aria-hidden="true">
      {GENERATION_QUALITIES.map(option => <span key={option} data-active={option === mode}>{generationModes[option].label}</span>)}
    </div>
    <p id={modeHelp} className={styles.muted}>{generationModes[mode].hint}</p>
  </div>
}
