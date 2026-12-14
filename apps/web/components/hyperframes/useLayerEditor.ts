'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { Composition } from '../../../../packages/hyperframes/src/layers'
import { supabaseBrowser } from '@/lib/supabase/client'
import type { LayerSceneDto } from '@/lib/hyperframes/layers'
import { applyLayerDelta, hasLayerDelta, layerDelta, layerRequest, LayerRequestError, type LayerDelta } from './layerEditorClient'

export function useLayerEditor(projectId: string, revisionId: string) {
  const path = '/api/hyperframes/projects/' + projectId + '/revisions/' + revisionId + '/layers'
  const [remote, setRemote] = useState<LayerSceneDto | null>(null)
  const [document, setDocument] = useState<Composition | null>(null)
  const [error, setError] = useState<LayerRequestError | null>(null)
  const [saving, setSaving] = useState(false)
  const [, updateHistory] = useState(0)
  const remoteRef = useRef<LayerSceneDto | null>(null)
  const documentRef = useRef<Composition | null>(null)
  const undo = useRef<LayerDelta[]>([])
  const redo = useRef<LayerDelta[]>([])
  const saveRef = useRef<Promise<void> | null>(null)
  const live = useRef(true)
  const conflict = useRef(false)
  const accounted = useRef(new Set<string>())

  const write = useCallback((next: Composition) => {
    documentRef.current = next
    setDocument(next)
  }, [])

  const accept = useCallback((next: LayerSceneDto, acknowledged?: Composition) => {
    if (!live.current || (remoteRef.current && next.sequence < remoteRef.current.sequence && !acknowledged)) return
    if (!acknowledged && remoteRef.current?.sequence === next.sequence &&
      JSON.stringify(remoteRef.current.images) === JSON.stringify(next.images)) {
      const previous = remoteRef.current.workerProgress
      const progress = next.workerProgress
      if ((!progress && previous) || (progress && (!previous ||
        progress.availability.observedAt > previous.availability.observedAt))) {
        const updated = { ...remoteRef.current, workerProgress: next.workerProgress }
        remoteRef.current = updated
        setRemote(updated)
      }
      return
    }
    const latest = remoteRef.current && next.sequence < remoteRef.current.sequence ? remoteRef.current : next
    const previous = remoteRef.current?.document
    const baseline = acknowledged ?? previous
    const outgoing = baseline && documentRef.current ? layerDelta(baseline, documentRef.current) : null
    if (!acknowledged && remoteRef.current && latest.version > remoteRef.current.version) {
      if (saveRef.current) return
      if (outgoing && hasLayerDelta(outgoing)) {
        conflict.current = true
        setError(new LayerRequestError('Lapisan disimpan di tab lain. Muat ulang atau simpan sebagai versi baru.', 'LAYER_CONFLICT'))
      }
    }
    if (previous) {
      for (const result of latest.suggestions) {
        if (result.applied && !accounted.current.has(result.id) && result.before &&
          !outgoing?.changes.some(change => change.id === result.targetId)) {
          undo.current = [...undo.current.slice(-49), { changes: [{ id: result.targetId, value: result.before }] }]
          redo.current = []
          updateHistory(value => value + 1)
        }
      }
    }
    latest.suggestions.forEach(result => accounted.current.add(result.id))
    remoteRef.current = latest
    setRemote(latest)
    if (!outgoing || !hasLayerDelta(outgoing)) write(latest.document)
    else {
      try { write(applyLayerDelta(latest.document, outgoing)) }
      catch {
        conflict.current = true
        setError(new LayerRequestError('Komposisi berubah di tab lain. Simpan sebagai versi baru.', 'LAYER_CONFLICT'))
      }
    }
  }, [write])

  const refresh = useCallback(async () => {
    try {
      const cursor = remoteRef.current?.sequence
      const next = await layerRequest<LayerSceneDto | null>(cursor === undefined ? path : path + '?after=' + cursor + '&worker=1')
      if (next) accept(next)
    }
    catch (cause) {
      if (live.current && !remoteRef.current) setError(cause instanceof LayerRequestError ? cause : new LayerRequestError('Lapisan gagal dimuat.'))
    }
  }, [accept, path])

  useEffect(() => {
    live.current = true
    void refresh()
    const interval = window.setInterval(() => void refresh(), 2000)
    window.addEventListener('online', refresh)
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
      window.removeEventListener('online', refresh)
    }
  }, [projectId, refresh, revisionId])

  const flush = useCallback(async () => {
    if (saveRef.current) return saveRef.current
    const run = async () => {
      for (;;) {
        if (conflict.current) throw new LayerRequestError('Muat versi tersimpan atau simpan sebagai versi baru.', 'LAYER_CONFLICT')
        const scene = documentRef.current
        const base = remoteRef.current
        if (!scene || !base) return
        const delta = layerDelta(base.document, scene)
        if (!hasLayerDelta(delta)) return
        setSaving(true)
        const next = await layerRequest<LayerSceneDto>(path, 'PATCH', { ...delta, expectedVersion: base.version })
        accept(next, scene)
        if (!live.current) return
        setError(null)
      }
    }
    const save = run().catch(cause => {
        if (cause instanceof LayerRequestError && cause.code === 'LAYER_CONFLICT') conflict.current = true
        if (live.current) setError(cause instanceof LayerRequestError ? cause : new LayerRequestError('Perubahan belum tersimpan.'))
        throw cause
      }).finally(() => {
        saveRef.current = null
        if (live.current) setSaving(false)
      })
    saveRef.current = save
    await save
  }, [accept, path])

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

  function edit(next: Composition) {
    const prior = documentRef.current
    if (!prior) return
    const reverse = layerDelta(next, prior)
    if (!hasLayerDelta(reverse)) return
    undo.current = [...undo.current.slice(-49), reverse]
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
      write(next)
      updateHistory(value => value + 1)
    } catch {
      setError(new LayerRequestError('Perubahan ini tidak dapat diterapkan setelah timeline berubah.'))
    }
  }

  return {
    path, remote, document, error, setError, saving, dirty, refresh, flush, edit,
    current: () => documentRef.current,
    canUndo: undo.current.length > 0, canRedo: redo.current.length > 0,
    undo: () => history(undo.current, redo.current), redo: () => history(redo.current, undo.current),
    reload: () => {
      if (remoteRef.current) write(remoteRef.current.document)
      conflict.current = false
      undo.current = []
      redo.current = []
      updateHistory(value => value + 1)
      setError(null)
      void refresh()
    },
  }
}
