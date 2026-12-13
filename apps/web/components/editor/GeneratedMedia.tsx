'use client'

import dynamic from 'next/dynamic'
import { useRef, useState } from 'react'
import type { ClipEditorPayload } from '@/lib/clipTypes'
import { Button } from '@/components/ui/button'

const SavedVideos = dynamic(() => import('../hyperframes/SavedVideos'), { ssr: false,
  loading: () => <p role="status" className="text-sm text-muted">Memuat video tersimpan…</p>,
})

export function GeneratedMedia({ projectId, originRevisionId, layeredOrigin, revisions, onAppend, onOpen }: {
  projectId: string; originRevisionId: string; revisions: NonNullable<ClipEditorPayload['generatedRevisions']>;
  layeredOrigin?: boolean
  onAppend: (mediaId: string, savedExport: boolean) => void; onOpen: (mediaId: string, savedExport: boolean) => void
}) {
  const [savedOpen, setSavedOpen] = useState(false)
  const opener = useRef<HTMLButtonElement>(null)
  const origin = revisions.find(revision => revision.revisionId === originRevisionId)
  const newer = revisions.find(revision => revision.number > (origin?.number ?? 0))
  return <section className="space-y-3 border-b border-border p-5" aria-labelledby="generated-media-title">
    <h2 id="generated-media-title" className="text-lg font-bold">Video Hyperframes</h2>
    {newer && <p role="status" className="text-sm text-foreground">v{newer.number} sudah siap. Edit di timeline ini tetap tersimpan.</p>}
    <div className="flex flex-wrap gap-3">
      {layeredOrigin && <a className="inline-flex min-h-11 cursor-pointer items-center text-sm font-bold underline underline-offset-4 hover:text-primary focus-visible:outline-2 focus-visible:outline-primary" href={`/editor?project=${projectId}&revision=${originRevisionId}`}>Buka editor lapisan</a>}
      <Button ref={opener} type="button" className="min-h-11" variant="secondary" onClick={() => setSavedOpen(true)}>Video tersimpan</Button>
    </div>
    <ul className="space-y-3">{revisions.map(revision => <li key={revision.exportId ?? revision.revisionId} className="space-y-2 border-t border-border pt-3">
      <p className="text-sm font-bold">{revision.name ?? 'Versi ' + revision.number}{revision.exportId ? ' · ' + revision.exportId.slice(0, 8) : revision.revisionId === originRevisionId ? ' · Asal timeline ini' : ''}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" className="min-h-11" variant="secondary" onClick={() => onAppend(revision.exportId ?? revision.revisionId, !!revision.exportId)}>Tambahkan ke timeline</Button>
        <Button type="button" size="sm" className="min-h-11" variant="ghost" onClick={() => onOpen(revision.exportId ?? revision.revisionId, !!revision.exportId)}>Buka klip</Button>
      </div>
    </li>)}</ul>
    {savedOpen && <SavedVideos projectId={projectId} returnFocus={opener} onClose={() => setSavedOpen(false)} />}
  </section>
}
