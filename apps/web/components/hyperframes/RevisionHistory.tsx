import { getStarter } from '@klipmatic/hyperframes/catalogue'
import { findMotionStyle } from '../../../../packages/hyperframes/src/motion-styles'
import { findLunaProfile } from '../../../../packages/hyperframes/src/luna-profiles'
import { findLayerStyle } from '../../../../packages/hyperframes/src/layer-styles'
import type { HyperframeRevisionDto } from '@/lib/hyperframes/types'
import styles from './hyperframes.module.css'

export function revisionStatus(revision: HyperframeRevisionDto): string {
  if (revision.workerProgress?.timedOut) return 'Processing timed out'
  if (revision.sourceStatus === 'failed') return 'Generation failed'
  if (revision.renderStatus === 'failed') return 'Render failed'
  if (revision.renderStatus === 'ready') return 'MP4 ready'
  if (revision.renderStatus === 'rendering') return 'Rendering MP4'
  if (revision.sourceStatus === 'ready') return revision.layered ? 'Layers ready' : 'Ready to render'
  if (revision.sourceStatus === 'validating') return 'Checking composition'
  if (revision.sourceStatus === 'generating') return 'Generating'
  return 'Queued'
}

export function RevisionHistory({ revisions, selectedId, onSelect, disabled }: { revisions: HyperframeRevisionDto[]; selectedId?: string; onSelect: (revision: HyperframeRevisionDto) => void; disabled: boolean }) {
  return <section className={styles.history} aria-labelledby="hyperframes-history"><div className={styles.sectionHeading}><h2 id="hyperframes-history">Version history</h2><span className={styles.muted}>{revisions.length} {revisions.length === 1 ? 'version' : 'versions'}</span></div>
    {!revisions.length ? <p className={styles.muted}>Generate a composition to create the first version.</p> : <ol>{revisions.map(revision => <li key={revision.id}>
      <button type="button" disabled={disabled} aria-pressed={selectedId === revision.id} aria-label={`View v${revision.number}, ${revisionStatus(revision)}`} onClick={() => onSelect(revision)}><span className={styles.version}>v{revision.number}</span><span className={styles.revisionInfo}><strong>{findLunaProfile(revision.input.styleProfileId)?.name ?? findMotionStyle(revision.input.motionStyleId)?.name ?? (revision.input.layerStyleId ? findLayerStyle(revision.input.layerStyleId)?.name : getStarter(revision.input.starterId)?.name) ?? 'Auto style'}</strong><span>{revision.input.output.duration}s · {revision.input.output.width}×{revision.input.output.height}</span></span><span className={styles.revisionStatus}>{revisionStatus(revision)}{revision.personalVideo && <small>{revision.personalVideo.provider} · {revision.personalVideo.model}</small>}{revision.clipId && <small>Timeline saved</small>}</span></button>
    </li>)}</ol>}
  </section>
}
