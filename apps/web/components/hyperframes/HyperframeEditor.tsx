'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { ClipEditor } from '../ClipEditor'
import { EditorPromptPanel } from './EditorPromptPanel'
import { useHyperframeProject } from './useHyperframeProject'
import { editorHref } from '@/lib/hyperframes/editorLocation'
import type { HyperframeProjectDto } from '@/lib/hyperframes/types'
import styles from './hyperframes.module.css'

export function HyperframeEditor({ ownerId, initialProject, targetRevisionId, generationEnabled }: {
  ownerId: string; initialProject?: HyperframeProjectDto; targetRevisionId?: string; generationEnabled: boolean
}) {
  const [clipId, setClipId] = useState<string | null>(null)
  const [targetId, setTargetId] = useState(targetRevisionId ?? initialProject?.activeRevisionId ?? initialProject?.selectedRevisionId)
  const [openError, setOpenError] = useState(false)
  const [openAttempt, setOpenAttempt] = useState(0)
  const opening = useRef<{ id: string; promise: Promise<string> } | null>(null)
  const onSubmitted = useCallback((project: string, revision: string) => {
    if (clipId) return
    history.replaceState(null, '', editorHref(project, revision))
    setTargetId(revision)
    setOpenError(false)
  }, [clipId])
  const state = useHyperframeProject(initialProject, initialProject?.id, {
    ownerId, initialRevisionId: targetRevisionId,
    onProjectCreated: project => history.replaceState(null, '', editorHref(project)),
    onRevisionSubmitted: onSubmitted,
  })
  const target = state.project?.revisions.find(item => item.id === targetId)
  const openTimeline = state.openTimeline
  useEffect(() => {
    if (clipId || !state.canOpenTarget || target?.renderStatus !== 'ready') return
    let live = true
    if (opening.current?.id !== target.id) opening.current = { id: target.id, promise: openTimeline(target) }
    void opening.current.promise.then(id => {
      if (!live) return
      history.replaceState(null, '', '/clips/' + id)
      setClipId(id)
    }, () => { if (live) setOpenError(true) })
    return () => { live = false }
  }, [clipId, target, openTimeline, openAttempt, state.canOpenTarget])

  const panel = <EditorPromptPanel state={state} enabled={generationEnabled} target={clipId ? undefined : target} collapsible={!!clipId} initiallyOpen />
  if (clipId) return <ClipEditor key={clipId} clipId={clipId} promptPanel={panel} />
  return <section aria-label="Editor video" className="editor-workspace overflow-hidden rounded-lg border border-border bg-surface">
    <header className="flex items-baseline justify-between border-b border-border px-4 py-3">
      <h1 className="text-lg font-bold">Editor</h1>
      <span className="text-sm text-muted">{state.project?.title ?? 'Project baru'}</span>
    </header>
    {openError && <div role="alert" className={styles.error}>Timeline belum terbuka. <button type="button" onClick={() => {
      opening.current = null; setOpenError(false); setOpenAttempt(value => value + 1)
    }}>Coba buka lagi</button></div>}
    <div className="grid lg:grid-cols-[minmax(18rem,23rem)_minmax(0,1fr)]">
      <div className="min-w-0 p-3 lg:max-h-[60vh] lg:overflow-y-auto lg:border-r lg:border-border">{panel}</div>
      <section aria-label="Pratinjau" className="grid place-items-center bg-background p-3 sm:min-h-40 lg:min-h-80">
        <div className={`${styles.emptyFrame} grid max-w-full place-items-center border border-border bg-surface text-xs text-muted`}
          style={{ aspectRatio: state.draft.output.width / state.draft.output.height }}>
          {target?.posterUrl ? <img src={target.posterUrl} alt="Poster versi pertama" className="max-h-full max-w-full object-contain" /> : 'Pratinjau'}
        </div>
      </section>
    </div>
    <section aria-label="Timeline kosong" className="border-t border-border p-4">
      <h2 className="mb-3 text-sm font-bold">Timeline</h2>
      <div className="border-b border-border pb-1 font-mono text-xs text-muted">0:00</div>
      <div className="mt-2 h-9 border-l-2 border-primary bg-background" />
    </section>
  </section>
}
