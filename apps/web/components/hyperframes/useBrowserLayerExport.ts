'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import type { Composition } from '../../../../packages/hyperframes/src/layers'
import { hasLayerAudio } from '../../../../packages/hyperframes/src/layer-audio'
import { canEncodeBrowserMp4 } from '@/lib/browserMp4'
import { BROWSER_LAYER_MAX_BYTES, type BrowserLayerClaim, type BrowserLayerLease, type BrowserLayerStatus } from '@/lib/hyperframes/browserExportTypes'
import { downloadMp4, mp4Digest, saveBrowserLayerMp4 } from '@/lib/hyperframes/browserSave'
import { deleteRecovery, listRecovery, putRecovery, type RecoveryRecord } from '@/lib/hyperframes/editorRecoveryStore'
import { encodeLayerMp4 } from '@/lib/hyperframes/encodeLayers'
import { layerCommand, layerRequest } from './layerEditorClient'

type ActiveExport = { abort: AbortController; claim?: BrowserLayerLease }
interface RecoveryFile extends RecoveryRecord { file: Blob; bytes: number; sha256: string; leaseId?: string }
type Held = { entry: RecoveryFile; claim?: BrowserLayerLease }
type State = { phase: 'idle' | 'preparing' } | { phase: 'rendering'; frame: number; total: number } |
  { phase: 'saving'; progress: number } | { phase: 'saved' | 'active-elsewhere'; exportId: string } |
  { phase: 'failed'; failedAt: 'preparing' | 'rendering' | 'saving'; reason: string; file?: Blob; exportId?: string }

const leaseConflict = (error: unknown): error is Error & { status: 409 } =>
  error instanceof Error && 'status' in error && error.status === 409

export function useBrowserLayerExport(projectId: string, revisionId: string, ownerId?: string, enabled = true) {
  const [state, setState] = useState<State>({ phase: 'idle' })
  const [recoveryFiles, setRecoveryFiles] = useState<RecoveryFile[]>([])
  const [storageUnavailable, setStorageUnavailable] = useState(false)
  const current = useRef<ActiveExport | null>(null)
  const retained = useRef<Held | null>(null)
  const alive = useRef(true)
  const scope = useMemo(() => ({ ownerId: ownerId ?? '', projectId, revisionId }), [ownerId, projectId, revisionId])
  const root = `/api/hyperframes/projects/${projectId}`
  const exportRoot = root + '/exports/'
  const path = (exportId: string) => exportRoot + exportId + '/browser'
  useEffect(() => {
    alive.current = true
    const onPageHide = () => {
      const claim = current.current?.claim ?? retained.current?.claim
      if (claim) void fetch(exportRoot + claim.exportId + '/browser/cancel', { method: 'POST', keepalive: true,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ leaseId: claim.leaseId }) }).catch(() => {})
    }
    window.addEventListener('pagehide', onPageHide)
    return () => {
      alive.current = false
      current.current?.abort.abort()
      window.removeEventListener('pagehide', onPageHide)
    }
  }, [exportRoot])

  useEffect(() => {
    if (!enabled || !scope.ownerId) return
    let active = true
    const completed: BrowserLayerStatus[] = []
    void listRecovery<RecoveryFile>('exports', scope).then(async records => {
      const valid = records.filter(entry => entry.ownerId === scope.ownerId && entry.projectId === scope.projectId &&
        entry.revisionId === scope.revisionId && entry.file instanceof Blob && entry.file.size === entry.bytes &&
        entry.bytes >= 12 && entry.bytes <= BROWSER_LAYER_MAX_BYTES && /^[a-f0-9]{64}$/.test(entry.sha256))
      if (!active) return
      // Show recoverable downloads even when the status request cannot reach the server.
      setRecoveryFiles(existing => [...valid.filter(entry => !existing.some(item => item.id === entry.id)), ...existing])
      await Promise.all(valid.map(async entry => {
        try {
          const remote = await layerRequest<BrowserLayerStatus>(exportRoot + entry.id + '/browser')
          if (!active || remote.revisionId !== scope.revisionId || remote.exportId !== entry.id || remote.state !== 'ready') return
          completed.push(remote)
          await deleteRecovery('exports', scope, entry.id)
          if (active) setRecoveryFiles(existing => existing.filter(item => item.id !== entry.id))
        } catch { /* The saved bytes remain available to the owner for another attempt. */ }
      }))
      if (active && completed[0] && !current.current) {
        setState(prior => prior.phase === 'idle' ? { phase: 'saved', exportId: completed[0]!.exportId } : prior)
      }
    }).catch(() => { if (active) setStorageUnavailable(true) })
    return () => { active = false }
  }, [enabled, exportRoot, scope])
  const show = (next: State) => { if (alive.current) setState(next) }

  async function forget(exportId: string) {
    if (scope.ownerId) await deleteRecovery('exports', scope, exportId).catch(() => {})
    if (alive.current) setRecoveryFiles(files => files.filter(entry => entry.id !== exportId))
  }

  async function run(claim: () => Promise<BrowserLayerClaim | BrowserLayerLease>, snapshot?: Composition, held?: Held) {
    if (current.current) return
    const action: ActiveExport = { abort: new AbortController() }
    current.current = action
    retained.current = held ?? null
    let file = held?.entry.file
    const { signal } = action.abort
    let failedAt: 'preparing' | 'rendering' | 'saving' = file ? 'saving' : 'preparing'
    let leaseTimer: ReturnType<typeof setInterval> | undefined
    let leaseError: Error | undefined
    const probe = async (composition: Composition) => {
      const capability = await canEncodeBrowserMp4({ ...composition.output, withAudio: hasLayerAudio(composition), maxBytes: BROWSER_LAYER_MAX_BYTES })
      if (!capability.supported) throw new Error(capability.reason ?? 'This device cannot encode the selected MP4.')
    }
    show({ phase: 'preparing' })
    try {
      if (snapshot) await probe(snapshot)
      signal.throwIfAborted()
      const acquired = await claim()
      if (acquired.revisionId !== revisionId || (held && acquired.exportId !== held.entry.id)) throw new Error('This video belongs to a different export.')
      if (acquired.state === 'ready') {
        await forget(acquired.exportId)
        show({ phase: 'saved', exportId: acquired.exportId })
        return
      }
      if (acquired.state !== 'claimed') { show({ phase: 'active-elsewhere', exportId: acquired.exportId }); return }
      action.claim = acquired
      signal.throwIfAborted()
      const renew = async () => {
        try {
          await layerRequest(path(acquired.exportId) + '/renew', 'POST', { leaseId: acquired.leaseId })
        } catch (error) {
          if (leaseConflict(error)) {
            leaseError = error
            action.abort.abort(error)
          }
        }
      }
      leaseTimer = setInterval(() => void renew(), 30_000)
      if (!file) {
        if (!('document' in acquired)) throw new Error('The export needs to be rendered again.')
        if (!snapshot) await probe(acquired.document)
        failedAt = 'rendering'
        file = await encodeLayerMp4({ document: acquired.document, images: acquired.images, signal,
          onProgress: (frame,total) => show({ phase: 'rendering', frame, total }) })
      }
      failedAt = 'saving'
      const entry: RecoveryFile = { ...scope, id: acquired.exportId, leaseId: acquired.leaseId, file, bytes: file.size,
        sha256: held?.entry.sha256 ?? await mp4Digest(file), updatedAt: Date.now() }
      retained.current = { claim: acquired, entry }
      show({ phase: 'saving', progress: 0 })
      if (scope.ownerId && held?.entry.leaseId !== entry.leaseId) {
        try {
          await putRecovery('exports', entry)
          if (alive.current) {
            setStorageUnavailable(false)
            setRecoveryFiles(files => [...files.filter(item => item.id !== entry.id), entry])
          }
        } catch { if (alive.current) setStorageUnavailable(true) }
      }
      const saved = await saveBrowserLayerMp4(projectId, acquired.exportId, acquired.leaseId, file, signal,
        progress => show({ phase: 'saving', progress }), entry.sha256)
      await forget(saved.exportId)
      show({ phase: 'saved', exportId: saved.exportId })
    } catch (error) {
      const acquired = action.claim
      const latest = () => acquired ? layerRequest<BrowserLayerStatus>(path(acquired.exportId)).catch(() => null) : null
      if (signal.aborted && !leaseError) {
        const observed = acquired && await layerRequest<BrowserLayerStatus>(path(acquired.exportId) + '/cancel', 'POST', { leaseId: acquired.leaseId })
          .catch(latest)
        if (observed?.state === 'ready') await forget(observed.exportId)
        show(observed?.state === 'ready' ? { phase: 'saved', exportId: observed.exportId } : { phase: 'idle' })
      } else {
        if (failedAt === 'saving') {
          const observed = await latest()
          if (observed?.state === 'ready') { await forget(observed.exportId); show({ phase: 'saved', exportId: observed.exportId }); return }
        } else if (acquired && !leaseError) {
          await layerRequest(path(acquired.exportId) + '/cancel', 'POST', { leaseId: acquired.leaseId }).catch(() => {})
        }
        show({ phase: 'failed', failedAt, reason: error instanceof Error ? error.message : 'The export could not finish.',
          file: retained.current?.entry.file, exportId: acquired?.exportId ?? held?.entry.id })
      }
    } finally {
      clearInterval(leaseTimer)
      current.current = null
    }
  }

  return {
    state, storageUnavailable, recoveryFiles,
    downloadable: Boolean(retained.current),
    render(document: Composition) {
      const snapshot = structuredClone(document)
      return run(() => layerCommand<BrowserLayerClaim>(`${root}/revisions/${revisionId}/layers/browser-export`, { document: snapshot }), snapshot)
    },
    retry: (exportId: string) => run(() => layerCommand<BrowserLayerClaim>(path(exportId) + '/retry', {})),
    async retrySave(exportId?: string) {
      const saved = exportId && recoveryFiles.find(item => item.id === exportId)
      const held = !exportId || retained.current?.entry.id === exportId ? retained.current : saved ? { entry: saved } : null
      if (!held || current.current) return
      const { claim, entry } = held
      const resume = () => layerCommand<BrowserLayerLease | BrowserLayerStatus>(path(entry.id) + '/resume', {
        bytes: entry.bytes, sha256: entry.sha256, ...(entry.leaseId ? { leaseId: entry.leaseId } : {}),
      })
      await run(async () => {
        if (!claim) {
          const latest = await layerRequest<BrowserLayerStatus>(path(entry.id))
          if (latest.state === 'ready' || (latest.state === 'active' && !entry.leaseId)) return latest
          return resume()
        }
        try {
          const latest = await layerRequest<BrowserLayerStatus>(path(claim.exportId) + '/renew', 'POST', { leaseId: claim.leaseId })
          return latest.state === 'ready' ? latest : claim
        } catch (error) {
          if (!leaseConflict(error)) throw error
          return resume()
        }
      }, undefined, held)
    },
    async discardRecovery(exportId: string) {
      if (retained.current?.entry.id === exportId) retained.current = null
      await forget(exportId)
      if (state.phase === 'failed' && state.exportId === exportId) show({ ...state, file: undefined })
    },
    hasFileFor: (id: string) => retained.current?.entry.id === id || recoveryFiles.some(entry => entry.id === id),
    cancel() { current.current?.abort.abort() },
    download(exportId?: string) {
      const file = exportId ? recoveryFiles.find(entry => entry.id === exportId)?.file : retained.current?.entry.file
      if (file) downloadMp4(file, `klipmatic-${revisionId.slice(0, 8)}.mp4`)
    },
  }
}
