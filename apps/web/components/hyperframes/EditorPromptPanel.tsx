'use client'

import { useEffect, useRef } from 'react'
import { PromptComposer } from './PromptComposer'
import { RevisionHistory, revisionStatus } from './RevisionHistory'
import { StarterFonts } from './StyleSample'
import { useHyperframeProject } from './useHyperframeProject'
import { editorHref } from '@/lib/hyperframes/editorLocation'
import type { HyperframeRevisionDto } from '@/lib/hyperframes/types'
import { WorkerAvailability } from '@/components/WorkerAvailability'
import styles from './hyperframes.module.css'

type Controller = ReturnType<typeof useHyperframeProject>

export function EditorPromptPanel({ state, enabled, target, collapsible, initiallyOpen = false, onSelectRevision, onGenerate }: {
  state: Controller; enabled: boolean; target?: HyperframeRevisionDto | null; collapsible?: boolean; initiallyOpen?: boolean
  onSelectRevision?: (revision: HyperframeRevisionDto) => void
  onGenerate?: () => void
}) {
  const active = state.project?.revisions.find(item => item.id === state.project?.activeRevisionId)
  const revision = target ?? state.selected
  const conflict = state.error?.code === 'DRAFT_CONFLICT'
  const disclosure = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    if (conflict && disclosure.current) disclosure.current.open = true
  }, [conflict, collapsible])
  const panel = <section aria-label="Hyperframes" className={styles.scope}>
    <StarterFonts />
    {!enabled && <p className={styles.notice}>Generasi video belum diaktifkan di server ini.</p>}
    {!state.connected && <p className={styles.notice} role="status">Koneksi terputus. Menghubungkan kembali…</p>}
    {state.error && <div className={styles.error} role="alert">
      <p>{state.error.message}</p>
      {conflict && <button type="button" className={styles.secondary} onClick={() => void state.reloadDraft()}>Muat draft tersimpan</button>}
    </div>}
    {(state.busy || active) && <p className={styles.notice} role="status">{state.busy ?? (active && `v${active.number} · ${revisionStatus(active)}`)}</p>}
    {active?.workerProgress && <WorkerAvailability snapshot={active.workerProgress.availability} />}
    {revision?.error && !revision.layered && <div className={styles.error} role="alert">
      <p>{revision.error.message}</p>
      <button type="button" className={styles.secondary} disabled={(!enabled && revision.sourceStatus !== 'ready') ||
        Boolean(active && (active.id !== revision.id || !active.workerProgress?.timedOut)) || !!state.busy}
        onClick={() => void state.retry(revision, revision.sourceStatus === 'ready' ? 'render' : 'generation')}>
        {revision.sourceStatus === 'ready' ? 'Coba render lagi' : 'Ulangi generasi sebagai versi baru'}
      </button>
    </div>}
    {revision?.sourceStatus === 'ready' && !revision.layered && revision.renderStatus === 'pending' && <button type="button" className={styles.primary} disabled={!!active || !!state.busy} onClick={() => void state.retry(revision, 'render')}>Render MP4</button>}
    <PromptComposer compact draft={state.draft} files={state.files} onFiles={state.setFiles}
      onChange={state.edit} onSubmit={onGenerate ?? (() => void state.generate())}
      disabled={!!state.busy || state.loading} canGenerate={enabled && !active && !conflict}
      busy={state.busy} hasRevisions={!!state.project?.revisions.length} />
    {!!state.project?.revisions.length && <RevisionHistory revisions={state.project.revisions}
      selectedId={target?.id ?? state.selected?.id} onSelect={onSelectRevision ?? state.restore} disabled={!!state.busy} />}
  </section>
  if (!collapsible) return panel
  return <details ref={disclosure} open={initiallyOpen} className="border-b border-border bg-surface px-4">
    <summary className="cursor-pointer py-3 font-bold">Hyperframes · Buat versi baru</summary>
    <div className="max-h-[55vh] max-w-2xl overflow-auto pb-4">{panel}</div>
  </details>
}

export function SavedEditorPrompt({ projectId, ownerId, enabled }: { projectId: string; ownerId: string; enabled: boolean }) {
  const state = useHyperframeProject(undefined, projectId, { ownerId, onRevisionSubmitted: (_project, revisionId, layered) => {
    if (layered) window.location.assign(editorHref(projectId, revisionId))
  } })
  return <EditorPromptPanel state={state} enabled={enabled} collapsible onSelectRevision={revision => {
    if (revision.layered) window.location.assign(editorHref(projectId, revision.id))
    else state.restore(revision)
  }} />
}
