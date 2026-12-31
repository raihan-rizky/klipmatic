import { ArrowDown, ArrowUp } from 'lucide-react'
import type { TimelineCommand, TimelineTrack } from '@klipmatic/engine'
import styles from '../hyperframes/layerEditor.module.css'

export function TrackOrderControls({ tracks, track, locked, onCommand }: {
  tracks: TimelineTrack[]
  track: TimelineTrack
  locked: boolean
  onCommand: (command: TimelineCommand) => void
}) {
  const visuals = tracks.filter(item => item.type === 'video').sort((a, b) => b.order - a.order)
  const index = visuals.findIndex(item => item.id === track.id)
  if (index < 0 || visuals.length < 2) return null
  return <fieldset className={styles.trackOrder} disabled={locked || track.locked}>
    <legend>Urutan layer</legend>
    <div className={styles.stackButtons}>
      {([[-1, 'Ke depan', ArrowUp], [1, 'Ke belakang', ArrowDown]] as const).map(([step, label, Icon]) => {
        const neighbor = visuals[index + step]
        return <button key={step} type="button" disabled={!neighbor}
          title={neighbor ? `${track.name} ${step < 0 ? 'di depan' : 'di belakang'} ${neighbor.name}` : label}
          onClick={() => neighbor && onCommand({ type: 'reorderTrack', trackId: track.id, order: neighbor.order })}>
          <Icon size={15} aria-hidden="true" /> {label}
        </button>
      })}
    </div>
  </fieldset>
}
