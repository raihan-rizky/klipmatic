'use client'

import { Diamond } from 'lucide-react'
import type { Composition, LayerGroup } from '../../../../packages/hyperframes/src/layers'
import { sceneTransitionKey, type SceneCut } from '../../../../packages/hyperframes/src/scene-transitions'
import { sceneCutLabels } from './SceneCutControls'
import styles from './layerEditor.module.css'

export function SceneStrip({ scene, cuts, frame, selectedCut, reviewIds, onSelectScene, onSelectCut }: {
  scene: Composition; cuts: SceneCut[]; frame: number; selectedCut: string | null; reviewIds: string[]
  onSelectScene: (group: LayerGroup) => void; onSelectCut: (cut: SceneCut, anchor: HTMLButtonElement) => void
}) {
  const groups = scene.groups.filter(group => group.scene).sort((left, right) => left.start - right.start)
  if (!groups.length) return null
  const limit = scene.output.fps * scene.output.duration
  const pct = (value: number) => `${value / limit * 100}%`
  const reviewGroups = new Set(scene.layers.filter(layer => reviewIds.includes(layer.id)).map(layer => layer.groupId))
  return <div className={styles.sceneRow} role="group" aria-label="Scenes">
    <span className={styles.sceneLabel}>Scenes</span>
    <div className={styles.sceneWell}>
      {groups.map(group => {
        const needsReview = reviewGroups.has(group.id)
        return <button key={group.id} type="button" className={styles.sceneSegment} style={{ left: pct(group.start), width: pct(group.end - group.start) }}
          aria-label={needsReview ? `${group.name}, text needs review` : group.name}
          aria-current={frame >= group.start && frame < group.end ? 'step' : undefined} onClick={() => onSelectScene(group)}>
          <span>{group.name}</span>{needsReview && <small>Text needs review</small>}
        </button>
      })}
      {cuts.map(cut => {
        const key = sceneTransitionKey({ fromGroupId: cut.from.id, toGroupId: cut.to.id })
        const title = `${cut.from.name} to ${cut.to.name}, ${sceneCutLabels[cut.transition?.style ?? 'cut']}`
        return <button key={key} type="button" className={styles.cutMarker} style={{ left: pct(cut.frame) }} data-scene-cut
          aria-label={title} title={title} aria-haspopup="dialog" aria-expanded={selectedCut === key}
          onClick={event => onSelectCut(cut, event.currentTarget)}>
          <Diamond aria-hidden size={15} fill={cut.transition ? 'currentColor' : 'none'} />
        </button>
      })}
    </div>
  </div>
}
