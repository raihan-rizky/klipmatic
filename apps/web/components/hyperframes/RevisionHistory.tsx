import { getStarter } from '@klipmatic/hyperframes/catalogue'
import { findLayerStyle } from '../../../../packages/hyperframes/src/layer-styles'
import type { HyperframeRevisionDto } from '@/lib/hyperframes/types'
import styles from './hyperframes.module.css'

export function revisionStatus(revision: HyperframeRevisionDto): string {
  if (revision.workerProgress?.timedOut) return 'Waktu pemrosesan habis.'
  if (revision.sourceStatus === 'failed') return 'Generasi gagal'
  if (revision.renderStatus === 'failed') return 'Render gagal'
  if (revision.renderStatus === 'ready') return 'MP4 siap'
  if (revision.renderStatus === 'rendering') return 'Merender MP4'
  if (revision.sourceStatus === 'ready') return revision.layered ? 'Lapisan siap' : 'Siap dirender'
  if (revision.sourceStatus === 'validating') return 'Memeriksa komposisi'
  if (revision.sourceStatus === 'generating') return 'Membuat animasi'
  return 'Menunggu giliran'
}

export function RevisionHistory({ revisions, selectedId, onSelect, disabled }: { revisions: HyperframeRevisionDto[]; selectedId?: string; onSelect: (revision: HyperframeRevisionDto) => void; disabled: boolean }) {
  return <section className={styles.history} aria-labelledby="hyperframes-history"><div className={styles.sectionHeading}><h2 id="hyperframes-history">Riwayat versi</h2><span className={styles.muted}>{revisions.length} versi</span></div>
    {!revisions.length ? <p className={styles.muted}>Versi pertama akan muncul setelah kamu mengirim prompt.</p> : <ol>{revisions.map(revision => <li key={revision.id}>
      <button type="button" disabled={disabled} aria-pressed={selectedId === revision.id} aria-label={`Lihat v${revision.number}: ${revisionStatus(revision)}`} onClick={() => onSelect(revision)}><span className={styles.version}>v{revision.number}</span><span className={styles.revisionInfo}><strong>{(revision.input.layerStyleId && findLayerStyle(revision.input.layerStyleId)?.name) || getStarter(revision.input.starterId)?.name || 'Auto dari prompt'}</strong><span>{revision.input.output.duration} detik · {revision.input.output.width}×{revision.input.output.height}</span></span><span className={styles.revisionStatus}>{revisionStatus(revision)}{revision.clipId && <small>Timeline tersimpan</small>}</span></button>
    </li>)}</ol>}
  </section>
}
