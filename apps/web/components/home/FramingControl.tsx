import { MoveHorizontal } from 'lucide-react'
import { DEFAULT_FRAMING, FOOTAGE } from './transport/state'
import styles from './home.module.css'

export function FramingControl({ onFrame, disabled }: { onFrame: (position: number) => void, disabled: boolean }) {
  return <label className={styles.framingControl}>
    <span className={styles.framingLabel}>Geser bingkai <MoveHorizontal aria-hidden="true" /></span>
    <span className={styles.framingTrack}>
      <img src={FOOTAGE.src} width={FOOTAGE.width} height={FOOTAGE.height} alt="" draggable={false} />
      <input type="range" min={0} max={100} step={1} defaultValue={DEFAULT_FRAMING * 100}
        aria-label="Geser bingkai 9:16" disabled={disabled}
        onPointerDown={event => {
          if (event.isPrimary && event.button === 0) onFrame(event.currentTarget.valueAsNumber / 100)
        }}
        onChange={event => onFrame(event.currentTarget.valueAsNumber / 100)} />
    </span>
  </label>
}
