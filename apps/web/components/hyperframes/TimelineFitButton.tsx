import styles from './layerEditor.module.css'

export function TimelineFitButton({ fitted, onFit }: { fitted: boolean; onFit: () => void }) {
  return (
    <button type="button" className={styles.timelineToolButton} aria-label="Fit timeline"
      aria-pressed={fitted} onClick={onFit}>
      Fit
    </button>
  )
}
