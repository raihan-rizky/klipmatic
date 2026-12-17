'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { Composition } from '../../../../packages/hyperframes/src/layers'
import { supabaseBrowser } from '@/lib/supabase/client'
import type { LayerSceneDto } from '@/lib/hyperframes/layers'
import { applyLayerDelta, changedLayerFields, hasLayerDelta, isLayerDeltaApplied, layerDelta, layerRequest, LayerRequestError, type LayerDelta } from './layerEditorClient'
import { rebaseLayerDraft, type LayerDraftRecord, type LayerSaveAttempt } from './layerDraftRecovery'
import { LayerDraftJournal } from './layerDraftJournal'

export function useLayerEditor(projectId: string, revisionId: string, ownerId?: string) {
  const path = '/api/hyperframes/projects/' + projectId + '/revisions/' + revisionId + '/layers'
  const [remote, setRemote] = useState<LayerSceneDto | null>(null)
  const [document, setDocument] = useState<Composition | null>(null)
  const [error, setError] = useState<LayerRequestError | null>(null)
  const [reconnecting, setReconnecting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [deviceDraft, setDeviceDraft] = useState<'pending' | 'saved' | 'unavailable' | null>(null)
  const [recoverable, setRecoverable] = useState<LayerDraftRecord[]>([])
  const [reviewDraft, setReviewDraft] = useState<LayerDraftRecord | null>(null)
  const [, updateHistory] = useState(0)
  const remoteRef = useRef<LayerSceneDto | null>(null)
  const documentRef = useRef<Composition | null>(null)
  const undo = useRef<LayerDelta[]>([])
  const redo = useRef<LayerDelta[]>([])
  const editSession = useRef<string | undefined>(undefined)
  const saveRef = useRef<Promise<void> | null>(null)
  const interruptedSave = useRef<(LayerSaveAttempt & { error: LayerRequestError }) | null>(null)
  const activeSave = useRef<LayerSaveAttempt | undefined>(undefined)
  const conflictBase = useRef<LayerSceneDto | null>(null)
  const journal = useRef<LayerDraftJournal | null>(null)
  const journalSequence = useRef(0)
  const live = useRef(true)
  const conflict = useRef(false)
  const accounted = useRef(new Set<string>())
  const currentPath = useRef(path)
  const loadedPath = useRef(path)
  const nextRead = useRef(0)
  const settledRead = useRef(0)
  currentPath.current = path

  useEffect(() => {
    if (!ownerId) return
    const storage = new LayerDraftJournal({ ownerId, projectId, revisionId })
    journal.current = storage
    setRecoverable([])
    setReviewDraft(null)
    setDeviceDraft(null)
    return () => { journal.current = null; storage.close() }
  }, [ownerId, projectId, revisionId])

  const write = useCallback((next: Composition) => {
    documentRef.current = next
    setDocument(next)
  }, [])

  const remember = useCallback(async (base: LayerSceneDto, next: Composition, submitted?: LayerSaveAttempt) => {
    const storage = journal.current
    if (!storage) return
    const sequence = ++journalSequence.current
    const source = conflictBase.current ?? base
    const delta = layerDelta(source.document, next)
    const content = (hasLayerDelta(delta) || submitted) ? { base: source.document, baseVersion: source.version, delta,
      submitted: submitted && { version: submitted.version, document: submitted.document, delta: submitted.delta } } : null
    setDeviceDraft(content ? 'pending' : null)
    try {
      await storage.save(content)
      if (journal.current === storage && journalSequence.current === sequence) setDeviceDraft(content ? 'saved' : null)
    } catch {
      if (journal.current === storage && journalSequence.current === sequence) setDeviceDraft('unavailable')
    }
  }, [])

  const accept = useCallback((next: LayerSceneDto, acknowledged?: Composition) => {
    const previous = remoteRef.current
    if (!live.current || currentPath.current !== path || (previous && next.sequence < previous.sequence && !acknowledged)) return
    if (!acknowledged && previous?.sequence === next.sequence &&
      JSON.stringify(previous.images) === JSON.stringify(next.images)) {
      const priorProgress = previous.workerProgress
      const progress = next.workerProgress
      const newerWorker = (!progress && priorProgress) || (progress && (!priorProgress ||
        progress.availability.observedAt > priorProgress.availability.observedAt))
      const newerGeneration = next.generation?.cursor !== previous.generation?.cursor &&
        (!next.generation || !previous.generation || next.generation.observedAt >= previous.generation.observedAt)
      if (newerWorker || newerGeneration) {
        const updated = { ...previous, workerProgress: newerWorker ? progress : priorProgress,
          generation: newerGeneration ? next.generation : previous.generation }
        remoteRef.current = updated
        setRemote(updated)
      }
      return
    }
    const latest = previous && next.sequence < previous.sequence ? previous : next
    const newerEdit = !acknowledged && previous && latest.version > previous.version
    let settledInterruptedSave = false
    if (newerEdit) {
      const interrupted = interruptedSave.current
      if (saveRef.current && !interrupted) return
      if (interrupted) {
        interruptedSave.current = null
        settledInterruptedSave = true
        // A lost response can still leave the submitted edit saved on the server.
        if (isLayerDeltaApplied(latest.document, interrupted.delta)) {
          acknowledged = interrupted.document
        }
        setError(current => current === interrupted.error ? null : current)
      }
    }
    const baseline = acknowledged ?? previous?.document
    const outgoing = baseline && documentRef.current ? layerDelta(baseline, documentRef.current) : null
    let rebased: Composition | undefined
    if (newerEdit && !acknowledged && outgoing && hasLayerDelta(outgoing) && !conflictBase.current) {
      const result = rebaseLayerDraft({ base: previous.document, baseVersion: previous.version, delta: outgoing }, latest.document, latest.version)
      if (result.valid && result.conflicts.length === 0) {
        rebased = result.document
        conflict.current = false
        setError(null)
      } else {
        conflict.current = true
        conflictBase.current = previous
        setError(new LayerRequestError('Layers changed while you were editing. Review the overlapping edits.', 'LAYER_CONFLICT'))
      }
    }
    if (previous) {
      for (const result of latest.suggestions) {
        if (result.applied && !accounted.current.has(result.id) && result.before &&
          !outgoing?.changes.some(change => change.id === result.targetId)) {
          const fields = changedLayerFields(result.layer, result.before)
          if (!fields.length) continue
          undo.current = [...undo.current.slice(-49), { changes: [{ id: result.targetId, value: result.before, fields }] }]
          redo.current = []
          editSession.current = undefined
          updateHistory(value => value + 1)
        }
      }
      for (const result of latest.groupSuggestions ?? []) {
        if (!result.applied || accounted.current.has(result.id)) continue
        const selected = result.changes.filter(change => !outgoing?.changes.some(local => local.id === change.layer.id &&
          (!local.fields || local.fields.some(field => change.fields.includes(field)))))
        if (!selected.length) continue
        undo.current = [...undo.current.slice(-49), { changes: selected.map(change => ({
          id: change.layer.id, value: change.before, fields: change.fields,
        })) }]
        redo.current = []
        editSession.current = undefined
        updateHistory(value => value + 1)
      }
    }
    latest.suggestions.filter(result => result.applied).forEach(result => accounted.current.add(result.id))
    latest.groupSuggestions?.filter(result => result.applied).forEach(result => accounted.current.add(result.id))
    remoteRef.current = latest
    setRemote(latest)
    if (!previous) setError(null)
    const draftBase = conflictBase.current
    const local = documentRef.current
    if (draftBase && local) {
      // Carry disjoint updates into both sides so they stay outside the draft being reviewed.
      const incoming = layerDelta(draftBase.document, latest.document)
      const background = rebaseLayerDraft({ base: draftBase.document, baseVersion: draftBase.version, delta: incoming },
        local, draftBase.version)
      if (background.valid && background.dirty) {
        try {
          const carried = layerDelta(local, background.document)
          conflictBase.current = { ...draftBase, document: applyLayerDelta(draftBase.document, carried) }
          write(background.document)
          void remember(latest, background.document)
        } catch { /* Keep the draft intact if the incoming structure depends on a conflicting change. */ }
      } else if (settledInterruptedSave) void remember(latest, local)
      return
    }
    if (!outgoing || !hasLayerDelta(outgoing)) {
      write(latest.document)
      if (acknowledged || settledInterruptedSave) void remember(latest, latest.document)
    }
    else {
      try {
        const merged = rebased ?? applyLayerDelta(latest.document, outgoing)
        write(merged)
        if (acknowledged || rebased) void remember(latest, merged)
      }
      catch {
        conflict.current = true
        setError(new LayerRequestError('The composition changed in another tab. Save as a new version.', 'LAYER_CONFLICT'))
      }
    }
  }, [path, remember, write])

  const refresh = useCallback(async () => {
    const read = ++nextRead.current
    const current = () => live.current && currentPath.current === path && read >= settledRead.current
    try {
      const snapshot = remoteRef.current
      const cursor = snapshot?.sequence
      const next = await layerRequest<LayerSceneDto | null>(cursor === undefined ? path
        : path + '?after=' + cursor + '&worker=1&progress=' + encodeURIComponent(snapshot?.generation?.cursor ?? ''))
      if (!current()) return false
      settledRead.current = read
      if (next) accept(next)
      setReconnecting(false)
      return true
    }
    catch (cause) {
      if (!current()) return false
      settledRead.current = read
      if (remoteRef.current) {
        if (!(cause instanceof LayerRequestError) || cause.status === 0 || cause.status === 408 ||
          cause.status === 429 || cause.status >= 500) setReconnecting(true)
        else setError(cause)
      } else setError(cause instanceof LayerRequestError ? cause : new LayerRequestError('Layers could not be loaded.'))
      return false
    }
  }, [accept, path])

  useEffect(() => {
    live.current = true
    if (loadedPath.current !== path) {
      loadedPath.current = path
      remoteRef.current = null
      documentRef.current = null
      undo.current = []
      redo.current = []
      accounted.current.clear()
      editSession.current = undefined
      saveRef.current = null
      interruptedSave.current = null
      activeSave.current = undefined
      conflictBase.current = null
      conflict.current = false
      setRemote(null)
      setDocument(null)
      setError(null)
      setSaving(false)
      setReconnecting(false)
    }
    void refresh()
    const interval = window.setInterval(() => void refresh(), 2000)
    let unsubscribe: (() => void) | undefined
    try {
      const client = supabaseBrowser()
      const channel = client.channel('layer-jobs:' + revisionId)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'jobs', filter: 'project_id=eq.' + projectId }, () => void refresh())
        .subscribe()
      unsubscribe = () => { void client.removeChannel(channel) }
    } catch { /* The polling path also runs without Supabase Realtime. */ }
    return () => {
      live.current = false
      unsubscribe?.()
      window.clearInterval(interval)
    }
  }, [path, projectId, refresh, revisionId])

  const flush = useCallback(async () => {
    if (saveRef.current) return saveRef.current
    const run = async () => {
      if (interruptedSave.current && !conflict.current) {
        const interrupted = interruptedSave.current
        if (!await refresh()) throw interrupted.error
      }
      while (live.current && currentPath.current === path) {
        if (conflict.current) throw new LayerRequestError('Reload the saved version or save as a new version.', 'LAYER_CONFLICT')
        const scene = documentRef.current
        const base = remoteRef.current
        if (!scene || !base) return
        const delta = layerDelta(base.document, scene)
        const unresolved = interruptedSave.current
        if (!hasLayerDelta(delta) && !unresolved) return
        const attempt = unresolved ?? { version: base.version, document: scene, delta }
        const needsFence = unresolved && hasLayerDelta(layerDelta(unresolved.document, scene))
        activeSave.current = attempt
        setSaving(true)
        await remember(base, scene, attempt)
        if (!live.current || currentPath.current !== path) return
        try {
          // Claim the old version before sending changed intent. A delayed write can no longer win afterward.
          const changes = needsFence ? { changes: [] } : delta
          const next = await layerRequest<LayerSceneDto>(path, 'PATCH', { ...changes, expectedVersion: base.version })
          if (!live.current || currentPath.current !== path) return
          interruptedSave.current = null
          activeSave.current = undefined
          accept(next, needsFence ? base.document : scene)
        } catch (cause) {
          if (!live.current || currentPath.current !== path) throw cause
          const failure = cause instanceof LayerRequestError ? cause : new LayerRequestError('Changes could not be saved.')
          if (unresolved && failure.code === 'LAYER_CONFLICT' && await refresh() && remoteRef.current &&
            remoteRef.current.version > base.version) continue
          if (remoteRef.current?.version === attempt.version &&
            (failure.status === 0 || failure.status === 408 || failure.status === 429 || failure.status >= 500)) {
            interruptedSave.current = { ...attempt, error: failure }
          }
          throw cause
        }
        if (!live.current || currentPath.current !== path) return
        setError(null)
      }
    }
    const save = run().catch(cause => {
      if (currentPath.current !== path) throw cause
      const failure = cause instanceof LayerRequestError ? cause : new LayerRequestError('Changes could not be saved.')
      if (failure.code === 'LAYER_CONFLICT') conflict.current = true
      if (live.current) setError(failure)
      throw cause
    }).finally(() => {
      if (currentPath.current === path) {
        activeSave.current = undefined
        saveRef.current = null
        if (live.current) setSaving(false)
      }
    })
    saveRef.current = save
    await save
  }, [accept, path, refresh, remember])

  useEffect(() => {
    const reconnect = () => {
      if (interruptedSave.current && !conflict.current) void flush().catch(() => undefined)
      else void refresh()
    }
    const disconnect = () => { if (remoteRef.current) setReconnecting(true) }
    window.addEventListener('online', reconnect)
    window.addEventListener('offline', disconnect)
    return () => {
      window.removeEventListener('online', reconnect)
      window.removeEventListener('offline', disconnect)
    }
  }, [flush, refresh])

  const dirty = !!document && !!remote && hasLayerDelta(layerDelta(remote.document, document))
  const hasUnconfirmedSave = Boolean(interruptedSave.current)
  useEffect(() => {
    if (!dirty || saving || error?.code === 'LAYER_CONFLICT' || error) return
    const timer = window.setTimeout(() => { void flush().catch(() => undefined) }, 500)
    return () => window.clearTimeout(timer)
  }, [dirty, document, error, flush, saving])
  useEffect(() => {
    if ((!dirty && !saving && !hasUnconfirmedSave) || deviceDraft === 'saved') return
    const beforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', beforeUnload)
    return () => window.removeEventListener('beforeunload', beforeUnload)
  }, [deviceDraft, dirty, hasUnconfirmedSave, saving])

  const restoreDraft = useCallback(async (record: LayerDraftRecord, selected?: ReadonlySet<string>, reviewedSequence?: number) => {
    const storage = journal.current
    const base = remoteRef.current
    const working = documentRef.current
    if (!storage || !base || saveRef.current || !working || hasLayerDelta(layerDelta(base.document, working)) ||
      (reviewedSequence !== undefined && base.sequence !== reviewedSequence)) return false
    const result = rebaseLayerDraft(record, base.document, base.version, selected)
    if (!result.valid || (result.conflicts.length && selected === undefined)) {
      setReviewDraft(record)
      return false
    }
    const stable = () => journal.current === storage && remoteRef.current?.sequence === base.sequence &&
      documentRef.current === working && !saveRef.current
    if (!await storage.adopt(record, stable)) return false
    setRecoverable(entries => entries.filter(entry => entry.id !== record.id))
    setReviewDraft(null)
    conflict.current = false
    conflictBase.current = null
    setError(null)
    write(result.document)
    if (result.dirty) {
      undo.current = [...undo.current.slice(-49), layerDelta(result.document, base.document)]
      redo.current = []
      updateHistory(value => value + 1)
    }
    const unconfirmed = record.submitted && base.version <= record.submitted.version ? record.submitted : undefined
    if (unconfirmed) interruptedSave.current = { ...unconfirmed, error: new LayerRequestError('Confirming an interrupted save.') }
    await remember(base, result.document, unconfirmed)
    if (unconfirmed) await flush().catch(() => {})
    return true
  }, [flush, remember, write])

  const readyForRecovery = Boolean(remote)
  useEffect(() => {
    const storage = journal.current
    if (!readyForRecovery || !storage) return
    let cancelled = false
    void storage.abandoned().then(async entries => {
      if (cancelled || journal.current !== storage) return
      setRecoverable(entries)
      if (entries.length === 1) await restoreDraft(entries[0]!)
    }).catch(() => {
      if (!cancelled && journal.current === storage) setDeviceDraft('unavailable')
    })
    return () => { cancelled = true }
  }, [ownerId, path, readyForRecovery, restoreDraft])

  async function discardDraft(record?: LayerDraftRecord) {
    const storage = journal.current
    if (record) {
      await storage?.discard(record)
      setRecoverable(entries => entries.filter(entry => entry.id !== record.id))
      setReviewDraft(current => current?.id === record.id ? null : current)
    } else {
      await storage?.save(null)
      setDeviceDraft(null)
    }
  }

  const overlappingDraft = conflictBase.current && document && ownerId ? {
    id: 'current-conflict', ownerId, projectId, revisionId, sequence: 0, updatedAt: 0,
    base: conflictBase.current.document, baseVersion: conflictBase.current.version,
    delta: layerDelta(conflictBase.current.document, document),
  } satisfies LayerDraftRecord : null

  function resolveOverlappingDraft(selected: ReadonlySet<string>, reviewedSequence: number) {
    const base = remoteRef.current
    if (!overlappingDraft || !base || base.sequence !== reviewedSequence || documentRef.current !== document) return false
    const result = rebaseLayerDraft(overlappingDraft, base.document, base.version, selected)
    if (!result.valid) return false
    conflict.current = false
    conflictBase.current = null
    setError(null)
    write(result.document)
    void remember(base, result.document)
    return true
  }

  function edit(next: Composition, session?: string) {
    const prior = documentRef.current
    if (!prior) return
    const reverse = layerDelta(next, prior)
    if (!hasLayerDelta(reverse)) return
    if (!session || editSession.current !== session) undo.current = [...undo.current.slice(-49), reverse]
    editSession.current = session
    redo.current = []
    write(next)
    if (remoteRef.current) void remember(remoteRef.current, next, activeSave.current ?? interruptedSave.current ?? undefined)
    updateHistory(value => value + 1)
  }

  function history(from: LayerDelta[], to: LayerDelta[]) {
    const current = documentRef.current
    const change = from.at(-1)
    if (!current || !change) return
    try {
      const next = applyLayerDelta(current, change)
      from.pop()
      to.push(layerDelta(next, current))
      editSession.current = undefined
      write(next)
      if (remoteRef.current) void remember(remoteRef.current, next, activeSave.current ?? interruptedSave.current ?? undefined)
      updateHistory(value => value + 1)
    } catch {
      setError(new LayerRequestError('The timeline changed and this edit could not be restored.'))
    }
  }

  return {
    path, remote, document, error, setError, saving, dirty, hasUnconfirmedSave, reconnecting, refresh, flush, edit,
    deviceDraft, recoverable, reviewDraft, restoreDraft, discardDraft,
    overlappingDraft, resolveOverlappingDraft,
    endEditSession(session: string) { if (editSession.current === session) editSession.current = undefined },
    current: () => documentRef.current,
    canUndo: undo.current.length > 0, canRedo: redo.current.length > 0,
    undo: () => history(undo.current, redo.current), redo: () => history(redo.current, undo.current),
    reload: () => {
      if (remoteRef.current) write(remoteRef.current.document)
      conflict.current = false
      conflictBase.current = null
      interruptedSave.current = null
      editSession.current = undefined
      undo.current = []
      redo.current = []
      updateHistory(value => value + 1)
      setError(null)
      if (remoteRef.current) void remember(remoteRef.current, remoteRef.current.document)
      void refresh()
    },
  }
}
