'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { EditSpecV3 } from '@klipmatic/engine'
import type { ClipEditRevision } from '@/lib/clipTypes'
import { clipDraftPrefix, readClipDrafts, removeClipDraft, storeClipDraft } from './clipDraftStorage'

type DraftRecovery = 'draft' | 'conflict' | 'review'
export type AutosaveStatus = 'saved' | 'unsaved' | 'saving' | 'error' | 'recovery' | 'conflict'

export interface AutosaveController {
  status: AutosaveStatus
  error: string | null
  recovery: DraftRecovery | null
  draftSpec?: EditSpecV3
  flush: () => Promise<number>
  retry: () => Promise<number>
  acceptSaved: (revision: ClipEditRevision) => void
  reviewDraft: (revision: ClipEditRevision) => void
  applyDraft: () => Promise<number>
}

const SAVE_FAILED = 'Perubahan gagal disimpan.'
const RECOVERY_REQUIRED = 'Buka versi tersimpan atau tinjau draf lokal terlebih dahulu.'

export function useEditorAutosave({
  clipId,
  ownerId,
  spec,
  initialRevision,
  delayMs = 1000,
}: {
  clipId: string
  ownerId?: string
  spec: EditSpecV3
  initialRevision: ClipEditRevision
  delayMs?: number
}): AutosaveController {
  const prefix = clipDraftPrefix(ownerId, clipId)
  // New writes belong to this editor instance, including after reopening another tab's draft.
  const [draftKey] = useState(() => prefix && typeof globalThis.crypto?.randomUUID === 'function' ? `${prefix}${crypto.randomUUID()}` : null)
  const [opened] = useState(() => {
    const savedSpec = JSON.stringify(initialRevision.editSpec)
    const drafts = readClipDrafts(prefix)
    const acknowledged = drafts.filter(draft => JSON.stringify(draft.editSpec) === savedSpec)
    return { acknowledged, latest: drafts.find(draft => !acknowledged.includes(draft)) ?? null }
  })
  const [recovery, setRecovery] = useState<DraftRecovery | null>(() => {
    if (!opened.latest) return null
    return opened.latest.editVersion === initialRevision.editVersion ? 'draft' : 'conflict'
  })
  const [status, setStatus] = useState<AutosaveStatus>(recovery === 'conflict' ? 'conflict' : recovery ? 'recovery' : 'saved')
  const [error, setError] = useState<string | null>(null)
  const mode = useRef(recovery)
  const latest = useRef(spec)
  const saved = useRef(initialRevision)
  const draft = useRef(opened.latest)
  const pending = useRef<ClipEditRevision | null>(null)
  const inFlight = useRef<Promise<number> | null>(null)

  useEffect(() => {
    opened.acknowledged.forEach(removeClipDraft)
  }, [opened])

  const rememberDraft = useCallback(() => {
    draft.current = storeClipDraft(draftKey, draft.current, {
      editSpec: latest.current, editVersion: saved.current.editVersion,
    })
  }, [draftKey])

  const clearDraft = useCallback(() => {
    removeClipDraft(draft.current)
    draft.current = null
  }, [])

  const changeRecovery = useCallback((next: DraftRecovery | null) => {
    mode.current = next
    setRecovery(next)
  }, [])

  const flush = useCallback(() => {
    if (mode.current) return Promise.reject(new Error(RECOVERY_REQUIRED))
    if (inFlight.current) return inFlight.current

    async function save() {
      while (pending.current || saved.current.editSpec !== latest.current) {
        // Retry the submitted snapshot first when its response may have been lost.
        const snapshot = pending.current ?? { editSpec: latest.current, editVersion: saved.current.editVersion }
        pending.current = snapshot
        setStatus('saving')
        const response = await fetch(`/api/clips/${clipId}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ editSpec: snapshot.editSpec, expectedVersion: snapshot.editVersion, renderStatus: 'draft' }),
        })
        if (response.status === 409) {
          pending.current = null
          rememberDraft()
          changeRecovery('conflict')
          throw new Error(RECOVERY_REQUIRED)
        }
        if (!response.ok) throw new Error(SAVE_FAILED)
        const revision = await response.json() as Partial<ClipEditRevision>
        if (revision?.editVersion !== snapshot.editVersion + 1) throw new Error(SAVE_FAILED)
        saved.current = { editSpec: snapshot.editSpec, editVersion: revision.editVersion }
        pending.current = null
        if (latest.current !== snapshot.editSpec) rememberDraft()
      }
      clearDraft()
      setStatus('saved')
      setError(null)
      return saved.current.editVersion
    }

    const request = save().catch((cause: unknown) => {
      setStatus(mode.current === 'conflict' ? 'conflict' : 'error')
      const message = cause instanceof Error && mode.current ? cause.message : SAVE_FAILED
      setError(message)
      throw new Error(message)
    }).finally(() => {
      inFlight.current = null
    })
    inFlight.current = request
    return request
  }, [changeRecovery, clearDraft, clipId, rememberDraft])

  useEffect(() => {
    if (spec === latest.current) return
    latest.current = spec
    if (!mode.current && !pending.current && spec === saved.current.editSpec) {
      clearDraft()
      setStatus('saved')
      setError(null)
      return
    }
    rememberDraft()
    if (mode.current) return
    setStatus('unsaved')
    const timer = window.setTimeout(() => void flush().catch(() => undefined), delayMs)
    return () => window.clearTimeout(timer)
  }, [clearDraft, delayMs, flush, rememberDraft, spec])

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (!draft.current || draft.current.durable) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [])

  const acceptSaved = useCallback((revision: ClipEditRevision) => {
    saved.current = revision
    latest.current = revision.editSpec
    pending.current = null
    clearDraft()
    changeRecovery(null)
    setStatus('saved')
    setError(null)
  }, [changeRecovery, clearDraft])

  const reviewDraft = useCallback((revision: ClipEditRevision) => {
    if (!draft.current) return
    saved.current = revision
    latest.current = draft.current.editSpec
    changeRecovery('review')
    setStatus('recovery')
    setError(null)
  }, [changeRecovery])

  const applyDraft = useCallback(() => {
    if (mode.current === 'review') changeRecovery(null)
    return flush()
  }, [changeRecovery, flush])

  return {
    status, error, recovery,
    get draftSpec() { return draft.current?.editSpec },
    flush, retry: flush, acceptSaved, reviewDraft, applyDraft,
  }
}
