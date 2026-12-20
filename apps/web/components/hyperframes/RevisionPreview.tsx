'use client'

import { getStarter } from '@klipmatic/hyperframes/catalogue'
import { findLunaProfile } from '../../../../packages/hyperframes/src/luna-profiles'
import type { HyperframeDraft, HyperframeRevisionDto } from '@/lib/hyperframes/types'
import { MotionStyleSample } from './MotionStyleSample'
import { StyleSample } from './StyleSample'
import { revisionStatus } from './RevisionHistory'
import { SourcePreview } from './SourcePreview'
import styles from './hyperframes.module.css'

export function RevisionPreview({ projectId, revision, draft, dirty, onRestore, onTimeline, onRetry, busy }: {
  projectId?: string;
  revision: HyperframeRevisionDto | null; draft: HyperframeDraft; dirty: boolean; onRestore: () => void;
  onTimeline: () => void; onRetry: (kind: 'generation' | 'render') => void; busy: boolean
}) {
  const output = dirty || !revision ? draft.output : revision.input.output
  const motion = findLunaProfile(draft.styleProfileId ?? draft.motionStyleId)
  const available = !dirty && revision?.renderStatus === 'ready'
  return <section className={styles.preview} aria-labelledby="hyperframes-preview-title">
    <div className={styles.sectionHeading}><h2 id="hyperframes-preview-title">{dirty ? 'Preview draft' : `Preview v${revision?.number ?? ''}`}</h2><span className={styles.muted}>{output.width}×{output.height} · 30 fps</span></div>
    {dirty && <div className={styles.draftNotice}><span>Contoh gaya, belum dirender</span>{revision && <button type="button" onClick={onRestore}>Kembali ke v{revision.number}</button>}</div>}
    <div className={styles.previewStage}>
      <div className={styles.previewFrame} style={{ aspectRatio: output.width / output.height, maxWidth: output.width >= output.height ? '100%' : '340px' }}>
        {dirty || !revision ? (motion ? <MotionStyleSample profile={motion} /> : <StyleSample starter={getStarter(draft.starterId)} ratio={output.width / output.height} />) : revision.videoUrl ? <video key={revision.id} controls playsInline preload="metadata" poster={revision.posterUrl ?? undefined} width={output.width} height={output.height} src={revision.videoUrl} aria-label={`Video versi ${revision.number}`} /> : revision.posterUrl && projectId ? <SourcePreview key={revision.id} projectId={projectId} revision={revision} /> : <div className={styles.waiting}><span className={styles.version}>v{revision.number}</span><strong>{revisionStatus(revision)}</strong><p>{revision.sourceStatus === 'failed' ? 'Prompt dan versi sebelumnya tetap tersimpan.' : 'Kamu bisa melihat versi lain sambil menunggu.'}</p></div>}
      </div>
    </div>
    <div className={styles.previewCaption}><span>{dirty ? (motion?.name ?? getStarter(draft.starterId)?.name ?? 'Auto dari prompt') : revision ? revisionStatus(revision) : 'Belum ada video'}</span><span>{output.duration} detik · Tanpa audio</span></div>
    {!dirty && revision?.error && <div className={styles.error} role="alert"><strong>{revisionStatus(revision)}</strong><p>{revision.error.message}</p><button type="button" className={styles.secondary} disabled={busy} onClick={() => onRetry(revision.sourceStatus === 'ready' ? 'render' : 'generation')}>{revision.sourceStatus === 'ready' ? 'Coba render lagi' : 'Ulangi generasi sebagai versi baru'}</button></div>}
    <div className={styles.previewActions}>
      {available && revision.downloadUrl ? <a className={styles.primary} href={revision.downloadUrl} aria-label={`Unduh MP4 asli v${revision.number}`}>Unduh MP4 asli v{revision.number}</a> : <button type="button" className={styles.primary} disabled>Unduh MP4 asli</button>}
      <button type="button" className={styles.secondary} disabled={!available || busy} onClick={onTimeline}>{revision?.clipId ? 'Buka timeline tersimpan' : 'Edit di timeline'}</button>
    </div>
    <p className={styles.muted}>Ubah teks dan gerak lewat prompt. Timeline mengedit video hasil render; ekspornya disimpan terpisah.</p>
  </section>
}
