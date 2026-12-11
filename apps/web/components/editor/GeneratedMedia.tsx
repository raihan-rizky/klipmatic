'use client'

import type { ClipEditorPayload } from '@/lib/clipTypes'
import { Button } from '@/components/ui/button'

export function GeneratedMedia({ projectId, originRevisionId, revisions, onAppend, onOpen }: {
  projectId: string; originRevisionId: string; revisions: NonNullable<ClipEditorPayload['generatedRevisions']>;
  onAppend: (revisionId: string) => void; onOpen: (revisionId: string) => void
}) {
  const origin = revisions.find(revision => revision.revisionId === originRevisionId)
  const newer = revisions.find(revision => revision.number > (origin?.number ?? 0))
  return <section className="space-y-3 border-b border-border p-5" aria-labelledby="generated-media-title">
    <h2 id="generated-media-title" className="text-lg font-bold">Video Hyperframes</h2>
    {newer && <p role="status" className="text-sm text-foreground">v{newer.number} sudah siap. Edit di timeline ini tetap tersimpan.</p>}
    <p className="text-xs leading-6 text-muted">Teks dan gerakan di dalam video diubah lewat prompt. Tambahkan versi di akhir timeline untuk mengedit hasil rendernya.</p>
    <a className="inline-flex min-h-11 cursor-pointer items-center text-sm font-bold underline underline-offset-4 hover:text-primary focus-visible:outline-2 focus-visible:outline-primary" href={`/projects/${projectId}`}>Kembali ke prompt</a>
    <ul className="space-y-3">{revisions.map(revision => <li key={revision.revisionId} className="space-y-2 border-t border-border pt-3">
      <p className="text-sm font-bold">Versi {revision.number}{revision.revisionId === originRevisionId ? ' · Asal timeline ini' : ''}</p>
      <div className="flex flex-wrap gap-2"><Button type="button" size="sm" className="min-h-11" variant="secondary" onClick={() => onAppend(revision.revisionId)}>Tambahkan v{revision.number}</Button>{revision.revisionId !== originRevisionId && <Button type="button" size="sm" className="min-h-11" variant="ghost" onClick={() => onOpen(revision.revisionId)}>Buka timeline v{revision.number}</Button>}</div>
    </li>)}</ul>
  </section>
}
