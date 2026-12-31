'use client'

import { useEffect, useRef, useState } from 'react'
import type { ClipLayerPromptReceipt, ClipPromptLayerKind } from '@/lib/clipTimelineLayers'
import type { LayerSceneDto } from '@/lib/hyperframes/layers'
import type { Composition } from '../../../../packages/hyperframes/src/layers'
import { layerCommand, layerRequest, LayerRequestError } from '../hyperframes/layerEditorClient'

type Request = {
  key: string
  kind: ClipPromptLayerKind
  prompt: string
  time: number
  receipt?: ClipLayerPromptReceipt
}

type PromptState = {
  request: Request | null
  ready?: Composition
  failed: boolean
  error: string
  sending: boolean
  generate: (kind: ClipPromptLayerKind, prompt: string, time: number) => Promise<boolean>
  retry: () => Promise<void>
  clear: () => void
}

function readRequest(storageKey: string) {
  try {
    return JSON.parse(sessionStorage.getItem(storageKey) ?? 'null') as Request | null
  } catch {
    return null
  }
}

function scenePath(receipt: ClipLayerPromptReceipt) {
  return `/api/hyperframes/projects/${receipt.projectId}/revisions/${receipt.revisionId}/layers`
}

export function useClipLayerPrompt(clipId: string, ownerId?: string): PromptState {
  const storageKey = `klipmatic:clip-layer:${ownerId ?? ''}:${clipId}`
  const [request, setRequest] = useState<Request | null>(null)
  const [scene, setScene] = useState<LayerSceneDto | null>(null)
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const busy = useRef(false)
  const receipt = request?.receipt
  const pending = scene?.pending.find(item => item.id === receipt?.layerId)
  const ready = scene?.document.layers.some(layer => layer.id === receipt?.layerId) ? scene?.document : undefined
  const failed = pending?.status === 'failed' || !!scene?.workerProgress?.timedOut

  useEffect(() => { setRequest(readRequest(storageKey)) }, [storageKey])

  function remember(next: Request | null) {
    try {
      if (next) sessionStorage.setItem(storageKey, JSON.stringify(next))
      else sessionStorage.removeItem(storageKey)
    } catch {}
    setRequest(next)
  }

  async function send(next: Request) {
    if (busy.current) return false
    busy.current = true
    setSending(true)
    setError('')
    remember(next)
    try {
      const result = await layerRequest<ClipLayerPromptReceipt>(
        `/api/clips/${clipId}/layer-prompt`, 'POST',
        { kind: next.kind, prompt: next.prompt, requestKey: next.key },
      )
      remember({ ...next, receipt: result })
      return true
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Prompt belum terkirim.')
      return false
    } finally {
      busy.current = false
      setSending(false)
    }
  }

  function generate(kind: ClipPromptLayerKind, prompt: string, time: number) {
    if (request?.receipt) return Promise.resolve(false)
    if (request?.kind === kind && request.prompt === prompt.trim()) return send(request)
    return send({ key: crypto.randomUUID(), kind, prompt: prompt.trim(), time })
  }

  useEffect(() => {
    if (!receipt) return
    let stopped = false
    let timer = 0
    async function poll() {
      try {
        const next = await layerRequest<LayerSceneDto>(scenePath(receipt!) + '?worker=1')
        if (stopped) return
        setError('')
        setScene(next)
        const target = next.pending.find(item => item.id === receipt!.layerId)
        if (target?.status === 'pending' && !next.workerProgress?.timedOut) {
          timer = window.setTimeout(poll, 1800)
        } else if (!target && !next.document.layers.some(layer => layer.id === receipt!.layerId)) {
          setError('Hasil layer tidak ditemukan.')
        }
      } catch (cause) {
        if (stopped) return
        const retry = !(cause instanceof LayerRequestError) || cause.status >= 500 || cause.status === 429
        setError(retry ? 'Menyambung ulang ke generator…' : (cause as Error).message)
        if (retry) timer = window.setTimeout(poll, 4000)
      }
    }
    void poll()
    return () => { stopped = true; window.clearTimeout(timer) }
  }, [receipt])

  async function retry() {
    if (busy.current || !request) return
    if (!receipt) {
      await send(request)
      return
    }
    if (!pending) return
    busy.current = true
    setSending(true)
    setError('')
    try {
      await layerCommand(scenePath(receipt) + '/retry', { runId: pending.runId })
      setScene(null)
      remember({ ...request, receipt: { ...receipt } })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Layer belum bisa diulang.')
    } finally {
      busy.current = false
      setSending(false)
    }
  }

  function clear() {
    setScene(null)
    setError('')
    remember(null)
  }

  return { request, ready, failed, error, sending, generate, retry, clear }
}
