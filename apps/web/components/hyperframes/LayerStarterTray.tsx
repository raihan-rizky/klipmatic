'use client'

import { AudioLines, GripVertical, LayoutTemplate, Plus } from 'lucide-react'
import { LAYER_STYLES } from '../../../../packages/hyperframes/src/layer-styles'
import { LayerStyleThumbnail } from './LayerStyleThumbnail'
import { layerStarterDragType, transitionStarterDragType } from './layerTimelineState'
import styles from './layerEditor.module.css'

const starters = [
  { id: 'background', name: 'Background', sample: 'background' },
  { id: 'transition', name: 'Transition', sample: 'transition' },
  { id: 'sound-effect', name: 'Sound effect', sample: 'sound' },
  ...LAYER_STYLES.filter(style => !style.effect).map(({ id, name }) => ({ id, name, sample: 'style' })),
]

export function LayerStarterTray({ canAddTransition = false, onAdd, onBrowse }: {
  canAddTransition?: boolean
  onAdd: (id: string) => void
  onBrowse: (opener: HTMLButtonElement) => void
}) {
  return <aside id="layer-properties" className={styles.inspector} tabIndex={-1} aria-label="Layer properties">
    <div className={styles.panelTop}><h3>Properties</h3></div>
    <section className={styles.starterTray} aria-label="Layer starters">
      <div className={styles.starterTrayHeader}>
        <h4><LayoutTemplate size={16} aria-hidden="true" /> Layer starters</h4>
        <button type="button" className={styles.starterBrowse} aria-haspopup="dialog"
          onClick={event => onBrowse(event.currentTarget)}>Browse all</button>
      </div>
      <p><span className={styles.dragHint}>Drag to the timeline. </span>Use + to add at the playhead.</p>
      <ul className={styles.starterList}>
        {starters.map(starter => {
          const transition = starter.id === 'transition'
          const disabled = transition && !canAddTransition
          const label = transition ? 'Add transition to nearest scene cut' : `Add ${starter.name} at the playhead`
          return <li key={starter.id} className={styles.starterItem} data-disabled={disabled || undefined}>
            <div className={styles.starterDrag} draggable={!disabled} onDragStart={event => {
              event.dataTransfer.effectAllowed = 'copy'
              event.dataTransfer.setData(transition ? transitionStarterDragType : layerStarterDragType, starter.id)
            }}>
              <GripVertical className={styles.starterGrip} size={14} aria-hidden="true" />
              {starter.sample === 'style' ? <LayerStyleThumbnail id={starter.id} />
                : <span className={styles.starterSwatch} data-kind={starter.sample} aria-hidden="true">
                  {starter.sample === 'sound' && <AudioLines size={16} />}
                </span>}
              <div className={styles.starterLabel}>
                <strong>{starter.name}</strong>
                {transition && <small>{disabled ? 'Needs a scene cut' : 'Fade through color'}</small>}
                {starter.sample === 'sound' && <small>Whoosh</small>}
              </div>
            </div>
            <button type="button" className={styles.starterAdd} aria-label={label} disabled={disabled}
              title={disabled ? 'Add two adjacent scenes to use a transition' : label}
              onClick={() => onAdd(starter.id)}><Plus size={18} aria-hidden="true" /></button>
          </li>
        })}
      </ul>
    </section>
  </aside>
}
