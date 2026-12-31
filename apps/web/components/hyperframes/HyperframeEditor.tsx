'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import { ClipEditor } from '@/components/ClipEditor'
import { EditorPromptPanel } from './EditorPromptPanel'
import { BalanceContext, useAvailability } from './Allowance'
import type { Allowance } from '@/lib/generation/allowance'
import { useHyperframeProject } from './useHyperframeProject'
import { editorHref } from '@/lib/hyperframes/editorLocation'
import type { HyperframeProjectDto } from '@/lib/hyperframes/types'
import type { HyperframeExportMode } from '@/lib/hyperframes/exportMode'
import type { Presentation } from '../../../../packages/hyperframes/src/layers'
import { AddLayerForm } from './AddLayerForm'
import { EmptyLayerRow, openLayerForm } from './EmptyLayerRow'
import { layerCommand } from './layerEditorClient'
import type { InitialLayerAction } from './LayerBoard'
import styles from './hyperframes.module.css'
import layerStyles from './layerEditor.module.css'

const LayerBoard = dynamic(() => import('@/components/hyperframes/LayerBoard').then(module => module.LayerBoard), {
  ssr: false, loading: () => <div className={layerStyles.shelfSkeleton} role="status" aria-label="Loading layer editor" />,
})
const SavedVideos = dynamic(() => import('./SavedVideos'), { ssr: false })
const LayerStyleBrowser = dynamic(() => import('./LayerStyleBrowser'), { ssr: false })
const LegacyPreview = dynamic(() => import('./SourcePreview').then(module => module.SourcePreview), {
  ssr: false, loading: () => <div className={layerStyles.shelfSkeleton} role="status" aria-label="Memuat pratinjau" />,
})

export function HyperframeEditor({ ownerId: initialOwner, initialBalance, initialProject, initialStarterId, targetRevisionId, targetExportId, exportMode = 'legacy', generationEnabled }: {
  initialBalance?: Allowance | null
  initialStarterId?: string
  ownerId: string; initialProject?: HyperframeProjectDto; targetRevisionId?: string; targetExportId?: string; exportMode?: HyperframeExportMode; generationEnabled: boolean
}) {
  const [ownerId, setOwnerId] = useState(initialOwner)
  const [clipId, setClipId] = useState<string | null>(null)
  const [targetId, setTargetId] = useState(targetRevisionId ?? initialProject?.activeRevisionId ?? initialProject?.selectedRevisionId)
  const [openError, setOpenError] = useState(false)
  const [openAttempt, setOpenAttempt] = useState(0)
  const [savedOpen, setSavedOpen] = useState(false)
  const [stylesOpen, setStylesOpen] = useState(false)
  const savedOpener = useRef<HTMLButtonElement>(null)
  const styleOpener = useRef<HTMLButtonElement>(null)
  const layerDisclosure = useRef<HTMLDetailsElement>(null)
  const [blankBusy, setBlankBusy] = useState(false)
  const starting = useRef(false)
  const [blankError, setBlankError] = useState('')
  const [initialAction, setInitialAction] = useState<InitialLayerAction>()
  const [interactive, setInteractive] = useState(false)
  useEffect(() => setInteractive(true), [])
  const saveLayers = useRef<(() => Promise<void>) | null>(null)
  const opening = useRef<{ id: string; promise: Promise<string> } | null>(null)
  const onSubmitted = useCallback((project: string, revision: string, layered?: boolean) => {
    if (clipId && !layered) return
    history.replaceState(null, '', editorHref(project, revision))
    setTargetId(revision)
    setClipId(null)
    setOpenError(false)
  }, [clipId])
  const state = useHyperframeProject(initialProject, initialProject?.id, {
    ownerId, initialRevisionId: targetRevisionId, initialStarterId, onOwner: setOwnerId, duration: initialBalance?.tier.duration,
    onProjectCreated: project => history.replaceState(null, '', editorHref(project)),
    onRevisionSubmitted: onSubmitted,
  })
  const target = state.project?.revisions.find(item => item.id === targetId)
  const candidateTarget = target?.clipKind === 'candidate' && target.clipId ? target : null
  const availability = useAvailability(initialBalance, ownerId, state.project?.id, targetId ?? undefined,
    state.project?.activeRevisionId, state.project?.revisions.length, state.error?.code)
  const tier = availability.balance?.tier
  if (tier && !tier.export) exportMode = 'paused'
  const openTimeline = state.openTimeline
  useEffect(() => {
    if (!candidateTarget?.clipId) return
    setOpenError(false)
    setClipId(current => current === candidateTarget.clipId ? current : candidateTarget.clipId)
  }, [candidateTarget])
  useEffect(() => {
    if (clipId || target?.layered || !state.canOpenTarget || target?.renderStatus !== 'ready') return
    let live = true
    if (opening.current?.id !== target.id) opening.current = { id: target.id, promise: openTimeline(target) }
    void opening.current.promise.then(id => {
      if (!live) return
      history.replaceState(null, '', '/clips/' + id)
      setClipId(id)
    }, () => { if (live) setOpenError(true) })
    return () => { live = false }
  }, [clipId, target, openTimeline, openAttempt, state.canOpenTarget])

  function openRevision(project: string, revision: string) {
    history.replaceState(null, '', editorHref(project, revision))
    setTargetId(revision)
    setClipId(null)
  }
  async function saveWorkingLayers() {
    try { await saveLayers.current?.(); return true }
    catch { return false }
  }
  async function startBlank(action: InitialLayerAction) {
    if (starting.current) return false
    starting.current = true
    setBlankBusy(true)
    setBlankError('')
    try {
      const project = await state.ensureProject()
      const result = await layerCommand<{ revisionId: string }>('/api/hyperframes/projects/' + project + '/layers', { draft: state.draft })
      setInitialAction(action)
      openRevision(project, result.revisionId)
      await state.refresh()
      return true
    } catch (cause) { setBlankError(cause instanceof Error ? cause.message : 'Timeline gagal dibuat.'); return false }
    finally { starting.current = false; setBlankBusy(false) }
  }
  const chooseStyle = (id: string, presentation: Presentation) => state.edit({
    layerStyleId: id, layerPresentation: presentation, starterId: null, generationMode: undefined, motionStyleId: undefined, styleProfileId: undefined,
  })
  const candidateMode = Boolean(clipId && target?.clipKind === 'candidate')
  const panel = <EditorPromptPanel state={state} enabled={generationEnabled} exportMode={exportMode} target={candidateMode ? target : clipId ? undefined : target} candidateMode={candidateMode} collapsible={!!clipId}
    onGenerate={fundingId => void (async () => {
      if (!await saveWorkingLayers()) return
      const base = target?.layered && (target.sourceStatus === 'ready' || state.draft.generationMode === 'modules')
        ? target.id : undefined
      await state.generate(base, fundingId)
    })()}
    onSelectRevision={revision => void (async () => {
      if (!await saveWorkingLayers()) return
      if (state.project && (!clipId || revision.layered || revision.clipKind === 'candidate')) openRevision(state.project.id, revision.id)
      state.restore(revision)
    })()} />
  if (clipId) return <BalanceContext.Provider value={availability}>
    <ClipEditor key={clipId} ownerId={ownerId} clipId={clipId} exportMode={exportMode} promptPanel={panel} generationEnabled={generationEnabled} />
  </BalanceContext.Provider>
  return <BalanceContext.Provider value={availability}><section aria-label="Video editor" className={`editor-workspace rounded-lg border border-border ${layerStyles.shell}`}>
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
      <h1 className="text-lg font-bold">Editor</h1>
      <div className={layerStyles.actions}><span className="self-center text-sm text-muted">{state.project?.title ?? 'New project'}</span>
        <button ref={savedOpener} type="button" className={layerStyles.button} disabled={!interactive || tier?.history === false || !ownerId} onClick={event => {
          savedOpener.current = event.currentTarget
          setSavedOpen(true)
        }}>Saved videos</button></div>
    </header>
    {openError && <div role="alert" className={styles.error}>The timeline could not be opened. <button type="button" onClick={() => {
      opening.current = null; setOpenError(false); setOpenAttempt(value => value + 1)
    }}>Retry</button></div>}
    <div className={layerStyles.editorLayout} data-editing={!!target?.layered}>
      <div className={layerStyles.workspace}>
      {target?.layered && state.project ? <LayerBoard key={target.id} ownerId={ownerId} projectId={state.project.id} revisionId={target.id}
        exportMode={exportMode} targetExportId={target.id === targetRevisionId ? targetExportId : undefined}
        draft={state.draft} generationEnabled={generationEnabled} initialAction={initialAction} saveGuard={saveLayers} onAction={() => setInitialAction(undefined)}
        onSaved={opener => { savedOpener.current = opener; setSavedOpen(true) }} onStyle={chooseStyle} onFork={id => {
          openRevision(state.project!.id, id)
          void state.refresh()
        }} /> : target?.sourceStatus === 'ready' && target.renderStatus !== 'ready' && state.project
        ? <LegacyPreview key={target.id} projectId={state.project.id} revision={target} />
        : <section aria-label="Preview" className="grid place-items-center bg-background p-3 sm:min-h-40 lg:min-h-80">
        <div className={`${styles.emptyFrame} grid max-w-full place-items-center border border-border bg-surface text-xs text-muted`}
          style={{ aspectRatio: state.draft.output.width / state.draft.output.height }}>
          {target?.posterUrl ? <img src={target.posterUrl} alt="Version poster" className="max-h-full max-w-full object-contain" /> : 'Preview'}
        </div>
      </section>}
      </div>
      <div className={layerStyles.projectPanel}>{panel}</div>
    </div>
    {!target?.layered && <section aria-label="Empty timeline" className="border-t border-border p-4">
      <div className={layerStyles.actions}><h2 className="mr-auto text-sm font-bold">Timeline</h2>
        <button ref={styleOpener} type="button" className={layerStyles.button} disabled={!interactive || blankBusy || tier?.manual === false} onClick={() => setStylesOpen(true)}>Layer styles</button>
        <AddLayerForm images={{}} targets={[]} enabled={generationEnabled} busy={blankBusy || !interactive} onAdd={(layer, graphic) => startBlank({ kind: 'manual', layer, graphic })}
          onSound={soundId => startBlank({ kind: 'sound', soundId })}
          disclosureRef={layerDisclosure} onPrompt={input => startBlank({ kind: 'prompt', input })} />
      </div>
      {blankError && <p className={layerStyles.error} role="alert">{blankError}</p>}
      {(blankBusy || (targetId && !target)) && <div className={layerStyles.shelfSkeleton} role="status" aria-label="Preparing timeline" />}
      <div className="border-b border-border pb-1 font-mono text-xs text-muted">0:00</div>
      <EmptyLayerRow onOpen={() => openLayerForm(layerDisclosure)} />
    </section>}
    {stylesOpen && <LayerStyleBrowser output={state.draft.output} returnFocus={styleOpener} onClose={() => setStylesOpen(false)} onChoose={chooseStyle}
      onInsert={(id, presentation, options) => void startBlank({ kind: 'preset', id, presentation, options })} />}
    {savedOpen && <SavedVideos projectId={state.project?.id} returnFocus={savedOpener} onClose={() => setSavedOpen(false)} />}
  </section></BalanceContext.Provider>
}
