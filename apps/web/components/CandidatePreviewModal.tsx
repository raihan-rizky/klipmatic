'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import {
  ArrowLeft,
  ArrowRight,
  Clapperboard,
  LoaderCircle,
  Play,
  RotateCcw,
} from 'lucide-react'
import type { ErrorCode } from '@klipmatic/shared'
import { candidateSourceUrl, type CandidateView } from '@/lib/candidates'
import { candidatePreviewJob, createPreviewClip, fetchClipPreviewStatus, promoteCandidateClip } from '@/lib/candidatePreviewClient'
import type { CandidatePreviewJobView } from '@/lib/candidatePreviewJobs'
import { messageFor } from '@/lib/errorMessages'
import { editorHref } from '@/lib/hyperframes/editorLocation'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'

type Playback = 'portrait' | 'source'

type PreviewState =
  | { kind: 'idle' }
  | { kind: 'preparing'; clipId: string | null }
  | { kind: 'ready'; clipId: string; url: string; playback: Playback; autoplay: boolean }
  | { kind: 'failed'; clipId: string | null; message: string; recoverPreview?: boolean }

export interface CandidatePreviewModalProps {
  candidate: CandidateView
  open: boolean
  hasPrevious: boolean
  hasNext: boolean
  initialClipId: string | null
  onOpenChange(open: boolean): void
  onPrevious(): void
  onNext(): void
  onClipResolved(candidateId: string, clipId: string): void
}

const POLL_DELAYS = [1000, 1500, 2000, 3000] as const

function durationLabel(startSec: number, endSec: number) {
  const duration = Math.max(0, Math.floor(endSec) - Math.floor(startSec))
  return `${Math.floor(duration / 60)}:${String(duration % 60).padStart(2, '0')}`
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      window.clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function isAbort(error: unknown) {
  return error instanceof DOMException && error.name === 'AbortError'
}

function availablePreview(candidate: CandidateView): PreviewState {
  const url = candidate.previewUrl ?? candidate.sourcePreviewUrl
  return url ? {
    kind: 'ready', clipId: '', url, playback: candidate.previewUrl ? 'portrait' : 'source',
    autoplay: Boolean(candidate.previewUrl) || candidate.previewStatus === 'failed',
  } : { kind: 'idle' }
}

export function CandidatePreviewModal({
  candidate,
  open,
  hasPrevious,
  hasNext,
  initialClipId,
  onOpenChange,
  onPrevious,
  onNext,
  onClipResolved,
}: CandidatePreviewModalProps) {
  const router = useRouter()
  const [state, setState] = useState<PreviewState>(() => availablePreview(candidate))
  const candidateRef = useRef(candidate)
  candidateRef.current = candidate
  const operationRef = useRef<AbortController | null>(null)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const failedPlayback = useRef(new Set<Playback>())

  const stopOperation = useCallback(() => {
    operationRef.current?.abort()
    operationRef.current = null
  }, [])

  const stopMedia = useCallback(() => {
    stopOperation()
    if (videoRef.current) {
      videoRef.current.pause()
      videoRef.current.removeAttribute('src')
      videoRef.current.load()
    }
  }, [stopOperation])

  useEffect(() => {
    failedPlayback.current.clear()
    setState(availablePreview(candidateRef.current))
    return stopOperation
  }, [candidate.id, open, stopOperation])

  useEffect(() => {
    setState(current => current.kind === 'idle' ? availablePreview(candidateRef.current) : current)
  }, [candidate.previewUrl, candidate.sourcePreviewUrl])

  const recoverPlayback = useCallback(async (
    failed: Playback, clipId: string | null, message: string, signal: AbortSignal,
  ) => {
    failedPlayback.current.add(failed)
    const alternate = failed === 'portrait' ? 'source' : 'portrait'
    if (!failedPlayback.current.has(alternate)) {
      const current = candidateRef.current
      let url = alternate === 'source' ? current.sourcePreviewUrl : current.previewUrl
      if (!url) {
        try {
          const status = await candidatePreviewJob(current.id, signal)
          if (alternate === 'source' && status.sourceReady) url = candidateSourceUrl(current.id)
          if (alternate === 'portrait' && status.status === 'ready' && status.prerendered !== false) url = status.url
        } catch (error) {
          if (isAbort(error) || signal.aborted) return
        }
      }
      if (signal.aborted) return
      if (url) {
        setState({ kind: 'ready', clipId: clipId ?? '', url, playback: alternate, autoplay: true })
        return
      }
    }
    if (!signal.aborted) setState({ kind: 'failed', clipId, message, recoverPreview: true })
  }, [])

  const poll = useCallback(async (id: string, signal: AbortSignal, firstPreview?: CandidatePreviewJobView) => {
    const scoped = firstPreview !== undefined
    const clipId = scoped ? null : id
    let initial = firstPreview
    let retryIndex = 0
    const deadline = Date.now() + 5 * 60_000
    while (!signal.aborted && Date.now() < deadline) {
      try {
        const status = initial ?? await (scoped ? candidatePreviewJob(id, signal) : fetchClipPreviewStatus(id, signal, true))
        initial = undefined
        if (signal.aborted) return
        if (status.status === 'ready' && status.url) {
          setState({ kind: 'ready', clipId: clipId ?? '', url: status.url, autoplay: scoped,
            playback: scoped && status.prerendered !== false ? 'portrait' : 'source' })
          return
        }
        if (status.status === 'failed') {
          const message = messageFor((status.errorCode ?? 'INTERNAL') as ErrorCode)
          if (scoped) await recoverPlayback('portrait', clipId, message, signal)
          else setState({ kind: 'failed', clipId, message })
          return
        }
      } catch (error) {
        if (isAbort(error) || signal.aborted) return
      }

      try {
        const wait = Math.min(POLL_DELAYS[Math.min(retryIndex, POLL_DELAYS.length - 1)]!, Math.max(0, deadline - Date.now()))
        await delay(wait, signal)
        retryIndex = Math.min(retryIndex + 1, POLL_DELAYS.length - 1)
      } catch (error) {
        if (isAbort(error)) return
        throw error
      }
    }
    if (!signal.aborted) {
      const message = 'Pratinjau belum siap. Coba cek lagi.'
      if (scoped) await recoverPlayback('portrait', clipId, message, signal)
      else setState({ kind: 'failed', clipId, message })
    }
  }, [recoverPlayback])

  const onDemand = candidate.previewOnDemand ?? (candidate.previewStatus === 'deferred')
  const startPreview = useCallback(async (repair = false) => {
    stopMedia()
    const operation = new AbortController()
    operationRef.current = operation
    setState({ kind: 'preparing', clipId: initialClipId })

    try {
      if (onDemand || repair) {
        const preview = await candidatePreviewJob(candidate.id, operation.signal, true)
        if (operation.signal.aborted) return
        router.refresh()
        await poll(candidate.id, operation.signal, preview)
        return
      }
      const { clipId } = await createPreviewClip(candidate.id, operation.signal, initialClipId ?? undefined)
      if (operation.signal.aborted) return
      if (clipId !== initialClipId) onClipResolved(candidate.id, clipId)
      setState({ kind: 'preparing', clipId })
      await poll(clipId, operation.signal)
    } catch (error) {
      if (isAbort(error) || operation.signal.aborted) return
      const message = error instanceof Error ? error.message : 'Gagal menyiapkan preview.'
      if (onDemand || repair) await recoverPlayback('portrait', initialClipId, message, operation.signal)
      else setState({ kind: 'failed', clipId: initialClipId, message })
    }
  }, [candidate.id, initialClipId, onClipResolved, onDemand, poll, recoverPlayback, router, stopMedia])

  const navigate = useCallback((direction: 'previous' | 'next') => {
    stopMedia()
    setState({ kind: 'idle' })
    if (direction === 'previous') onPrevious()
    else onNext()
  }, [onNext, onPrevious, stopMedia])

  const editClip = useCallback(async () => {
    const knownClip = state.kind === 'idle' ? null : state.clipId
    const clipId = candidate.savedClipId || knownClip || initialClipId
    stopMedia()
    const operation = new AbortController()
    operationRef.current = operation
    setState({ kind: 'preparing', clipId })
    try {
      const created = await createPreviewClip(candidate.id, operation.signal, clipId ?? undefined)
      if (operation.signal.aborted) return
      onClipResolved(candidate.id, created.clipId)
      const promoted = await promoteCandidateClip(created.clipId, operation.signal)
      if (operation.signal.aborted) return
      router.push(editorHref(promoted.projectId, promoted.revisionId))
    } catch (error) {
      if (isAbort(error) || operation.signal.aborted) return
      setState({
        kind: 'failed',
        clipId,
        message: error instanceof Error ? error.message : 'Gagal membuka editor.',
      })
    }
  }, [candidate.id, candidate.savedClipId, initialClipId, onClipResolved, router, state, stopMedia])

  function handleOpenChange(nextOpen: boolean) {
    if (!nextOpen) stopMedia()
    onOpenChange(nextOpen)
  }

  function handleKeyDown(event: React.KeyboardEvent) {
    const target = event.target as HTMLElement
    if (['VIDEO', 'INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(target.tagName)) return
    if (event.key === 'ArrowLeft' && hasPrevious) {
      event.preventDefault()
      navigate('previous')
    }
    if (event.key === 'ArrowRight' && hasNext) {
      event.preventDefault()
      navigate('next')
    }
  }

  const poster = candidate.thumbnailUrl ?? undefined

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent onKeyDown={handleKeyDown} className="max-w-5xl p-0 sm:p-0">
        <header className="pr-16 p-4 pb-3 sm:p-6 sm:pb-4">
          <div className="flex flex-wrap items-center gap-2">
            <Badge>#{candidate.rank}</Badge>
            {candidate.analysisOrigin === 'transcript_fallback' ? (
              <span className="text-sm text-muted">Saran dari transkrip</span>
            ) : (
              <Badge variant="score" aria-label={`skor ${Math.round(candidate.score * 100)}`}>
                {Math.round(candidate.score * 100)}
              </Badge>
            )}
            <span className="text-sm font-bold text-muted">
              {durationLabel(candidate.startSec, candidate.endSec)}
            </span>
          </div>
          <DialogTitle className="mt-3 pr-2 text-lg sm:text-2xl">
            {candidate.title}
          </DialogTitle>
          <DialogDescription className="sr-only">
            Preview video untuk kandidat peringkat {candidate.rank}.
          </DialogDescription>
        </header>

        <div
          data-testid="candidate-preview-media"
          className="relative mx-auto h-[48svh] max-h-[25rem] w-full overflow-hidden bg-black sm:aspect-[9/16] sm:h-auto sm:max-h-none sm:max-w-sm"
        >
          {state.kind === 'ready' ? (
            <video
              key={state.url}
              ref={videoRef}
              data-testid="candidate-preview-video"
              className="size-full object-contain"
              src={state.url}
              poster={poster}
              controls
              autoPlay={state.autoplay}
              muted={state.autoplay}
              playsInline
              preload="auto"
              onError={(event) => {
                if (event.currentTarget !== videoRef.current) return
                stopOperation()
                const operation = new AbortController()
                operationRef.current = operation
                const clipId = state.clipId || initialClipId
                const message = state.playback === 'portrait'
                  ? 'Pratinjau tersimpan belum bisa diputar.' : 'Potongan video belum bisa diputar.'
                setState({ kind: 'preparing', clipId })
                void recoverPlayback(state.playback, clipId, message, operation.signal)
              }}
            />
          ) : (
            <>
              {poster ? (
                <img src={poster} alt="" className="size-full object-cover" />
              ) : (
                <div className="size-full bg-surface-soft" />
              )}
              <div className="absolute inset-0 grid place-items-center bg-black/35 p-4">
                {state.kind === 'idle' && (
                  <Button
                    type="button"
                    size="icon"
                    className="size-14 rounded-full"
                    aria-label={`Putar preview ${candidate.title}`}
                    onClick={() => void startPreview()}
                  >
                    <Play className="size-6 fill-current" aria-hidden="true" />
                  </Button>
                )}
                {state.kind === 'preparing' && (
                  <div role="status" className="flex items-center gap-3 rounded-lg bg-black/75 px-4 py-3 text-sm font-bold text-white">
                    <LoaderCircle className="size-5 motion-safe:animate-spin" aria-hidden="true" />
                    Menyiapkan pratinjau…
                  </div>
                )}
                {state.kind === 'failed' && (
                  <div className="max-w-md rounded-lg bg-black/80 p-4 text-center text-white">
                    <p role="alert" className="text-sm leading-6">{state.message}</p>
                    <Button
                      type="button"
                      variant="secondary"
                      className="mt-3"
                      onClick={() => void startPreview(state.recoverPreview)}
                    >
                      <RotateCcw className="size-4" aria-hidden="true" />
                      {state.recoverPreview ? 'Siapkan pratinjau' : 'Coba lagi'}
                    </Button>
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        <div className="space-y-5 p-4 sm:p-6">
          <div>
            <p className="text-base font-bold leading-7 text-foreground">{candidate.hookText}</p>
            {candidate.reason && (
              <p className="mt-2 text-sm leading-6 text-muted">{candidate.reason}</p>
            )}
          </div>

          <footer className="grid grid-cols-[44px_1fr_44px] gap-2 border-t border-border pt-4 sm:grid-cols-[1fr_auto_1fr]">
            <Button
              type="button"
              variant="secondary"
              size="icon"
              aria-label="Candidate sebelumnya"
              disabled={!hasPrevious}
              onClick={() => navigate('previous')}
              className="sm:w-auto sm:px-4"
            >
              <ArrowLeft className="size-4" aria-hidden="true" />
              <span className="hidden sm:inline">Sebelumnya</span>
            </Button>
            <Button type="button" onClick={() => void editClip()}>
              <Clapperboard className="size-4" aria-hidden="true" />
              {candidate.savedClipId ? 'Lanjutkan edit' : 'Edit klip'}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="icon"
              aria-label="Candidate berikutnya"
              disabled={!hasNext}
              onClick={() => navigate('next')}
              className="sm:ml-auto sm:w-auto sm:px-4"
            >
              <span className="hidden sm:inline">Berikutnya</span>
              <ArrowRight className="size-4" aria-hidden="true" />
            </Button>
          </footer>
        </div>
      </DialogContent>
    </Dialog>
  )
}
