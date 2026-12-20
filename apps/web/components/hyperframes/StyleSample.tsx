import type { CSSProperties } from 'react'
import type { StyleStarter } from '@klipmatic/hyperframes/catalogue'
import fonts from '../../../../packages/hyperframes/assets/fonts.json'
import styles from './hyperframes.module.css'

export function StarterFonts() {
  return <style>{fonts.map(font => `@font-face{font-family:"${font.family}";font-style:normal;font-weight:${font.weight};font-display:swap;src:url("/hyperframes-fonts/${font.path.slice(6)}") format("woff2")}`).join('\n')}</style>
}

export function StyleSample({ starter, ratio = 1, compact = false }: { starter: StyleStarter | null; ratio?: number; compact?: boolean }) {
  const palette = starter?.palette ?? ['#f5f1df', '#171912', '#d6ff3f']
  return <div aria-hidden="true" className={styles.sample} data-shape={starter?.shape ?? 'auto'} style={{
    '--sample-bg': palette[0], '--sample-ink': palette[1], '--sample-accent': palette[2],
    '--sample-font': `"${starter?.display ?? 'Inter'}", sans-serif`, '--sample-weight': starter?.weight ?? 700,
    aspectRatio: ratio,
  } as CSSProperties}>
    {!compact && <span className={styles.sampleLabel}>{starter?.name ?? 'Auto dari prompt'}</span>}
    <span className={styles.sampleTitle} data-sample-title="">{(starter?.sample ?? ['Ide jadi', 'gerak.']).map(line => <span key={line}>{line}</span>)}</span>
    {!compact && <span className={styles.sampleFoot}>Contoh gaya</span>}
  </div>
}

export function Palette({ colors }: { colors: string[] }) {
  return <div className={styles.palette} aria-label={`Palet ${colors.join(', ')}`}>{colors.map(color => <span key={color} title={color} style={{ backgroundColor: color }} />)}</div>
}
