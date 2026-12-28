'use client'
import { useBalance } from './Allowance'
import { PersonalVideoButton } from './PersonalVideoButton'
import { referenceStyleId } from '@/lib/hyperframes/types'

import { useEffect, useId, useRef, useState } from 'react'
import { Layers } from 'lucide-react'
import { PromptComposer } from './PromptComposer'
import { RevisionHistory, revisionStatus } from './RevisionHistory'
import { StarterFonts } from './StyleSample'
import { useHyperframeProject } from './useHyperframeProject'
import { editorHref } from '@/lib/hyperframes/editorLocation'
import type { HyperframeRevisionDto } from '@/lib/hyperframes/types'
import type { HyperframeExportMode } from '@/lib/hyperframes/exportMode'
import { WorkerAvailability } from '@/components/WorkerAvailability'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { layerCommand } from './layerEditorClient'
import styles from './hyperframes.module.css'

type Controller = ReturnType<typeof useHyperframeProject>

export function EditorPromptPanel({ state, enabled, exportMode = 'legacy', target, candidateMode = false, collapsible, onSelectRevision, onGenerate }: {
  state: Controller; enabled: boolean; target?: HyperframeRevisionDto | null; candidateMode?: boolean; collapsible?: boolean
  onSelectRevision?: (revision: HyperframeRevisionDto) => void
  onGenerate?: (fundingId?: string) => void
  exportMode?: HyperframeExportMode
}) {
  const active = state.project?.revisions.find(item => item.id === state.project?.activeRevisionId)
  const { balance, canGenerate } = useBalance()
  const revision = target ?? state.selected
  const conflict = state.error?.code === 'DRAFT_CONFLICT'
  const revisions = state.project?.revisions ?? []
  const hasHistory = balance?.tier.history !== false && revisions.length > 0
  const statusId = useId()
  const versionsTitle = useRef<HTMLHeadingElement>(null)
  const [showVersions, setShowVersions] = useState(false)
  const [copying, setCopying] = useState(false)
  const [copyError, setCopyError] = useState('')
  async function copyLegacy() {
    if (!revision || !state.project) return
    setCopying(true); setCopyError('')
    try {
      const { revisionId } = await layerCommand<{ revisionId: string }>(`/api/hyperframes/projects/${state.project.id}/revisions/${revision.id}/editable-copy`, {})
      window.location.assign(editorHref(state.project.id, revisionId))
    } catch (error) { setCopyError(error instanceof Error ? error.message : 'The editable copy could not be created.') }
    finally { setCopying(false) }
  }
  useEffect(() => {
    if (conflict && collapsible) setShowVersions(true)
  }, [conflict, collapsible])
  const panel = <section aria-label="Hyperframes" className={styles.scope}>
    <StarterFonts />
    {!enabled && <p className={styles.notice}>Generasi video belum diaktifkan di server ini.</p>}
    {!state.connected && <p className={styles.notice} role="status">Koneksi terputus. Menghubungkan kembali…</p>}
    {state.error && <div className={styles.error} role="alert">
      <p>{state.error.message}</p>
      {conflict && <button type="button" className={styles.secondary} onClick={() => void state.reloadDraft()}>Muat draft tersimpan</button>}
    </div>}
    {state.busy && <p className={styles.notice} role="status">{state.busy}</p>}
    {!state.busy && active && !(target?.layered && target.id === active.id) && <p className={styles.notice} role="status">v{active.number} · {revisionStatus(active)}</p>}
    {active?.workerProgress && !(target?.layered && target.id === active.id) && <WorkerAvailability snapshot={active.workerProgress.availability} />}
    {revision?.error && !candidateMode && !revision.layered && (revision.sourceStatus === 'failed' || exportMode === 'legacy') && <div className={styles.error} role="alert">
      <p>{revision.error.message}</p>
      <button type="button" className={styles.secondary} disabled={(!enabled && revision.sourceStatus !== 'ready') ||
        Boolean(active && (active.id !== revision.id || !active.workerProgress?.timedOut)) || !!state.busy}
        onClick={() => void state.retry(revision, revision.sourceStatus === 'ready' ? 'render' : 'generation')}>
        {revision.sourceStatus === 'ready' ? 'Coba render lagi' : 'Retry with Luna'}
      </button>
      {revision.sourceStatus === 'failed' && <PersonalVideoButton styleReference={!!referenceStyleId(revision.input)} label="Retry with my key" disabled={!enabled || !!active || !!state.busy} onConfirm={id => void state.retry(revision,'generation',id)} />}
    </div>}
    {revision?.sourceStatus === 'ready' && !candidateMode && !revision.layered && revision.renderStatus === 'pending' && exportMode === 'legacy' && <button type="button" className={styles.primary} disabled={!!active || !!state.busy} onClick={() => void state.retry(revision, 'render')}>Render MP4</button>}
    {revision && !candidateMode && !revision.layered && exportMode !== 'legacy' && <div className={styles.notice}>
      <p>An editable copy uses the saved prompt and assets. Its appearance can differ from this version.</p>
      <button type="button" className={styles.primary} disabled={!canGenerate || !enabled || copying || !!active || !!state.busy} onClick={() => void copyLegacy()}>
        {copying ? 'Creating editable copy…' : 'Create editable copy'}
      </button>
      {copyError && <p role="alert">{copyError}</p>}
    </div>}
    <div className={collapsible ? styles.clipProjectForm : undefined}>
        <PromptComposer compact draft={state.draft} files={state.files} onFiles={state.setFiles}
          onChange={state.edit} onSubmit={onGenerate ?? (() => void state.generate())}
          disabled={!!state.busy || state.loading} canGenerate={enabled && !active && !conflict}
          busy={state.busy} hasRevisions={revisions.length > 0} />
        {enabled && balance?.tier.personalKeys !== false && <PersonalVideoButton styleReference={!!referenceStyleId(state.draft)} label="Use my API key" disabled={!state.draft.prompt.trim() || !!state.busy || state.loading || !!active || conflict} onConfirm={id => onGenerate ? onGenerate(id) : void state.generate(undefined,id)} />}
        <div className="flex flex-wrap items-center gap-2">
          {state.project && state.saved && !state.busy && !state.saving
            ? <p role="status" className="text-sm text-muted">
              Draf tersimpan di <a href="/projects?view=editor" className="font-bold underline underline-offset-4">Editor Tersimpan</a>.
            </p>
            : <button type="button" className={styles.secondary}
              disabled={!!state.busy || state.saving || state.loading || conflict ||
                (!state.project && !state.draft.prompt.trim() && !state.files.length)}
              onClick={() => void state.saveDraft()}>Simpan draf</button>}
        </div>
    </div>
    {hasHistory && <RevisionHistory revisions={revisions} selectedId={target?.id ?? state.selected?.id}
      onSelect={onSelectRevision ?? state.restore} disabled={!!state.busy} />}
  </section>
  if (!collapsible) return panel
  const summaryStatus = state.error ? 'Periksa draf' : state.busy || (active ? revisionStatus(active) : hasHistory ? `${revisions.length} versi` : '')
  return <Sheet open={showVersions} onOpenChange={setShowVersions}>
    <SheetTrigger asChild>
      <Button type="button" variant="secondary" className={styles.clipProjectTrigger} aria-label="Versi proyek"
        aria-describedby={summaryStatus ? statusId : undefined}>
        <Layers size={17} className="shrink-0" aria-hidden="true" />
        <span className="min-w-0">Versi<span className="hidden lg:inline"> proyek</span>
          {summaryStatus && <span id={statusId} className="sr-only lg:not-sr-only lg:block lg:truncate lg:text-xs lg:font-normal lg:text-muted">{summaryStatus}</span>}
        </span>
      </Button>
    </SheetTrigger>
    <SheetContent className={styles.clipProjectSheet} overlayClassName="bg-black/35 backdrop-blur-none"
      closeLabel="Tutup panel versi" aria-describedby={undefined} onOpenAutoFocus={event => {
        if (versionsTitle.current) {
          event.preventDefault()
          versionsTitle.current.focus({ preventScroll: true })
        }
      }}>
      <header className={styles.clipProjectSheetHeader}>
        <SheetTitle ref={versionsTitle} tabIndex={-1}>Versi proyek</SheetTitle>
      </header>
      <div className={styles.clipProjectContent}>{panel}</div>
    </SheetContent>
  </Sheet>
}

export function SavedEditorPrompt({ projectId, ownerId, enabled, exportMode }: { projectId: string; ownerId: string; enabled: boolean; exportMode?: HyperframeExportMode }) {
  const state = useHyperframeProject(undefined, projectId, { ownerId, onRevisionSubmitted: (_project, revisionId, layered) => {
    if (layered) window.location.assign(editorHref(projectId, revisionId))
  } })
  return <EditorPromptPanel state={state} enabled={enabled} exportMode={exportMode} collapsible onSelectRevision={revision => {
    if (revision.layered) window.location.assign(editorHref(projectId, revision.id))
    else state.restore(revision)
  }} />
}
