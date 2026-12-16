'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { Composition } from '../../../../packages/hyperframes/src/layers'
import { supabaseBrowser } from '@/lib/supabase/client'
import type { LayerSceneDto } from '@/lib/hyperframes/layers'
import { applyLayerDelta, changedLayerFields, hasLayerDelta, isLayerDeltaApplied, layerDelta, layerRequest, LayerRequestError, type LayerDelta } from './layerEditorClient'

type SaveAttempt = { version: number; document: Composition; delta: LayerDelta }

export function useLayerEditor(projectId: string, revisionId: string) {
  const path = '/api/hyperframes/projects/' + projectId + '/revisions/' + revisionId + '/layers'
  const [remote, setRemote] = useState<LayerSceneDto | null>(null)
  const [document, setDocument] = useState<Composition | null>(null)
  const [error, setError] = useState<LayerRequestError | null>(null)
  const [reconnecting, setReconnecting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [, updateHistory] = useState(0)
  const remoteRef = useRef<LayerSceneDto | null>(null)
  const documentRef = useRef<Composition | null>(null)
  const undo = useRef<LayerDelta[]>([])
  const redo = useRef<LayerDelta[]>([])
  const editSession = useRef<string | undefined>(undefined)
  const saveRef = useRef<Promise<void> | null>(null)
  const interruptedSave = useRef<(SaveAttempt & { error: LayerRequestError }) | null>(null)
  const live = useRef(true)
  const conflict = useRef(false)
  const accounted = useRef(new Set<string>())
  const currentPath = useRef(path)
  const loadedPath = useRef(path)
  const nextRead = useRef(0)
  const settledRead = useRef(0)
  currentPath.current = path

  const write = useCallback((next: Composition) => {
    documentRef.current = next
    setDocument(next)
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
    if (newerEdit) {
      const interrupted = interruptedSave.current
      if (saveRef.current && !interrupted) return
      if (interrupted) {
        interruptedSave.current = null
        // A lost response can still leave the submitted edit saved on the server.
        if (latest.version === interrupted.version + 1 && isLayerDeltaApplied(latest.document, interrupted.delta)) {
          acknowledged = interrupted.document
          setError(current => current === interrupted.error ? null : current)
        }
      }
    }
    const baseline = acknowledged ?? previous?.document
    const outgoing = baseline && documentRef.current ? layerDelta(baseline, documentRef.current) : null
    if (newerEdit && !acknowledged && outgoing && hasLayerDelta(outgoing)) {
      conflict.current = true
      setError(new LayerRequestError('Layers changed in another tab. Reload or save as a new version.', 'LAYER_CONFLICT'))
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
    }
    latest.suggestions.forEach(result => accounted.current.add(result.id))
    remoteRef.current = latest
    setRemote(latest)
    if (!previous) setError(null)
    if (!outgoing || !hasLayerDelta(outgoing)) write(latest.document)
    else {
      try { write(applyLayerDelta(latest.document, outgoing)) }
      catch {
        conflict.current = true
        setError(new LayerRequestError('The composition changed in another tab. Save as a new version.', 'LAYER_CONFLICT'))
      }
    }
  }, [path, write])

  const refresh = useCallback(async () => {
    const read = ++nextRead.current
    const current = () => live.current && currentPath.current === path && read >= settledRead.current
    try {
      const snapshot = remoteRef.current
      const cursor = snapshot?.sequence
      const next = await layerRequest<LayerSceneDto | null>(cursor === undefined ? path
        : path + '?after=' + cursor + '&worker=1&progress=' + encodeURIComponent(snapshot?.generation?.cursor ?? ''))
      if (!current()) return
      settledRead.current = read
      if (next) accept(next)
      setReconnecting(false)
    }
    catch (cause) {
      if (!current()) return
      settledRead.current = read
      if (remoteRef.current) {
        if (!(cause instanceof LayerRequestError) || cause.status === 0 || cause.status === 408 ||
          cause.status === 429 || cause.status >= 500) setReconnecting(true)
        else setError(cause)
      } else setError(cause instanceof LayerRequestError ? cause : new LayerRequestError('Layers could not be loaded.'))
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
    let attempt: SaveAttempt | undefined
    const run = async () => {
      if (interruptedSave.current && !conflict.current) await refresh()
      while (live.current && currentPath.current === path) {
        if (conflict.current) throw new LayerRequestError('Reload the saved version or save as a new version.', 'LAYER_CONFLICT')
        const scene = documentRef.current
        const base = remoteRef.current
        if (!scene || !base) return
        const delta = layerDelta(base.document, scene)
        if (!hasLayerDelta(delta)) {
          const interrupted = interruptedSave.current
          if (interrupted) {
            interruptedSave.current = null
            setError(current => current === interrupted.error ? null : current)
          }
          return
        }
        attempt = { version: base.version, document: scene, delta }
        interruptedSave.current = null
        setSaving(true)
        const next = await layerRequest<LayerSceneDto>(path, 'PATCH', { ...delta, expectedVersion: base.version })
        accept(next, scene)
        if (!live.current || currentPath.current !== path) return
        setError(null)
      }
    }
    const save = run().catch(cause => {
      if (currentPath.current !== path) throw cause
      const failure = cause instanceof LayerRequestError ? cause : new LayerRequestError('Changes could not be saved.')
      if (failure.code === 'LAYER_CONFLICT') conflict.current = true
      else if (attempt && (failure.status === 0 || failure.status === 408 || failure.status === 429 || failure.status >= 500)) {
        interruptedSave.current = { ...attempt, error: failure }
      }
      if (live.current) setError(failure)
      throw cause
    }).finally(() => {
      if (currentPath.current === path) {
        saveRef.current = null
        if (live.current) setSaving(false)
      }
    })
    saveRef.current = save
    await save
  }, [accept, path, refresh])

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
  useEffect(() => {
    if (!dirty || saving || error?.code === 'LAYER_CONFLICT' || error) return
    const timer = window.setTimeout(() => { void flush().catch(() => undefined) }, 500)
    return () => window.clearTimeout(timer)
  }, [dirty, document, error, flush, saving])
  useEffect(() => {
    if (!dirty) return
    const beforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', beforeUnload)
    return () => window.removeEventListener('beforeunload', beforeUnload)
  }, [dirty])

  function edit(next: Composition, session?: string) {
    const prior = documentRef.current
    if (!prior) return
    const reverse = layerDelta(next, prior)
    if (!hasLayerDelta(reverse)) return
    if (!session || editSession.current !== session) undo.current = [...undo.current.slice(-49), reverse]
    editSession.current = session
    redo.current = []
    write(next)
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
      updateHistory(value => value + 1)
    } catch {
      setError(new LayerRequestError('The timeline changed and this edit could not be restored.'))
    }
  }

  return {
    path, remote, document, error, setError, saving, dirty, reconnecting, refresh, flush, edit,
    endEditSession(session: string) { if (editSession.current === session) editSession.current = undefined },
    current: () => documentRef.current,
    canUndo: undo.current.length > 0, canRedo: redo.current.length > 0,
    undo: () => history(undo.current, redo.current), redo: () => history(redo.current, undo.current),
    reload: () => {
      if (remoteRef.current) write(remoteRef.current.document)
      conflict.current = false
      interruptedSave.current = null
      editSession.current = undefined
      undo.current = []
      redo.current = []
      updateHistory(value => value + 1)
      setError(null)
      void refresh()
    },
  }
}
