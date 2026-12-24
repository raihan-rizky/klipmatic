'use client'

import { useRef, useState } from 'react'
import { Clock3, ImageOff, Play, Quote } from 'lucide-react'
import { clipStyleLabel, recommendClipStyle } from '@klipmatic/engine'
import { type CandidateView, formatRange } from '@/lib/candidates'
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { StatePanel } from '@/components/StatePanel'
import { CandidatePreviewModal } from './CandidatePreviewModal'
import { CreateClipButton } from './CreateClipButton'

function durationLabel(startSec: number, endSec: number) {
  const duration = Math.max(0, Math.floor(endSec) - Math.floor(startSec))
  return `${Math.floor(duration / 60)}:${String(duration % 60).padStart(2, '0')}`
}

function mediaNotes(evidence: CandidateView['mediaEvidence']): string[] {
  const labels: string[] = []
  if (evidence?.shotChanges !== undefined) labels.push(`${evidence.shotChanges} pergantian gambar`)
  if (evidence?.leadingSilenceSec && evidence.leadingSilenceSec >= 0.7) {
    const seconds = evidence.leadingSilenceSec.toLocaleString('id-ID', { maximumFractionDigits: 1 })
    labels.push(`Hening di awal ${seconds} dtk`)
  }
  return labels
}

export function CandidateList({ candidates }: { candidates: CandidateView[] }) {
  const [browse, setBrowse] = useState<{ id: string; order: Pick<CandidateView, 'id' | 'rank' | 'score'>[] } | null>(null)
  const [broken, setBroken] = useState<Record<string, string>>({})
  const [clipIds, setClipIds] = useState<Record<string, string>>({})
  const previewButtons = useRef(new Map<string, HTMLButtonElement>())

  if (candidates.length === 0) {
    return (
      <StatePanel
        title="Belum ada kandidat klip."
        description="Kandidat terbaik akan muncul di sini setelah analisis selesai."
      />
    )
  }

  const byId = new Map(candidates.map(candidate => [candidate.id, candidate]))
  const activeBrowse = browse && byId.has(browse.id) ? browse : null
  const listed = activeBrowse ? activeBrowse.order.flatMap(previous => {
    const candidate = byId.get(previous.id)
    return candidate ? [{ ...candidate, ...previous }] : []
  }) : candidates
  const activeIndex = listed.findIndex(candidate => candidate.id === activeBrowse?.id)
  const activeCandidate = listed[activeIndex]

  function browseTo(index: number) {
    const candidate = listed[index]
    if (candidate) setBrowse({ id: candidate.id,
      order: activeBrowse?.order ?? listed.map(({ id, rank, score }) => ({ id, rank, score })) })
  }

  function rememberClip(candidateId: string, clipId: string) {
    setClipIds((current) => ({ ...current, [candidateId]: clipId }))
  }

  return (
    <>
      <ol className="grid gap-4 xl:grid-cols-2">
        {listed.map((candidate, index) => {
          const poster = candidate.thumbnailUrl
          const hasPoster = poster && broken[candidate.id] !== poster
          const notes = mediaNotes(candidate.mediaEvidence)
          return (
            <li key={candidate.id}>
              <Card className="group flex h-full flex-col overflow-hidden rounded-lg transition duration-200 hover:-translate-y-0.5 hover:border-primary/30">
                <button
                  ref={(element) => {
                    if (element) previewButtons.current.set(candidate.id, element)
                    else previewButtons.current.delete(candidate.id)
                  }}
                  type="button"
                  aria-label={`Preview ${candidate.title}`}
                  className="relative block aspect-video w-full cursor-pointer overflow-hidden bg-surface-soft text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
                  onClick={() => browseTo(index)}
                >
                  {hasPoster ? (
                    <img
                      src={poster}
                      alt={candidate.title}
                      className="size-full object-cover motion-safe:transition motion-safe:duration-300 motion-safe:group-hover:scale-[1.02]"
                      onError={() => setBroken((current) => ({
                        ...current,
                        [candidate.id]: poster,
                      }))}
                    />
                  ) : (
                    <div
                      data-testid="candidate-thumbnail-placeholder"
                      className="grid aspect-video size-full place-items-center bg-surface-soft text-muted"
                    >
                      <ImageOff className="size-8" aria-hidden="true" />
                    </div>
                  )}
                  <span className="absolute left-3 top-3 rounded-md bg-black/80 px-2.5 py-1 text-xs font-black text-white">
                    #{candidate.rank}
                  </span>
                  {candidate.previewStatus === 'rendering' && !candidate.sourcePreviewUrl && (
                    <span
                      data-testid="candidate-preview-rendering"
                      className="absolute right-3 top-3 rounded-md bg-black/80 px-2.5 py-1 text-xs font-bold text-white"
                    >
                      Menyiapkan preview…
                    </span>
                  )}
                  {candidate.previewStatus === 'failed' && !candidate.sourcePreviewUrl && (
                    <span
                      data-testid="candidate-preview-failed"
                      className="absolute right-3 top-3 rounded-md bg-destructive/90 px-2.5 py-1 text-xs font-bold text-white"
                    >
                      Preview gagal
                    </span>
                  )}
                  <span className="absolute bottom-3 right-3 rounded-md bg-black/80 px-2 py-1 font-mono text-xs font-bold text-white">
                    {durationLabel(candidate.startSec, candidate.endSec)}
                  </span>
                  <span className="absolute left-1/2 top-1/2 grid size-12 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-primary text-primary-foreground shadow-lg transition group-hover:scale-105">
                    <Play className="ml-0.5 size-5 fill-current" aria-hidden="true" />
                  </span>
                </button>

                <CardContent className="flex flex-1 flex-col pt-5 sm:pt-6">
                  <div className="flex flex-wrap items-center gap-2">
                    {candidate.analysisOrigin === 'transcript_fallback' ? (
                      <span className="text-xs font-semibold text-muted">Saran dari transkrip</span>
                    ) : (
                      <Badge
                        variant="score"
                        aria-label={`skor ${Math.round(candidate.score * 100)}`}
                      >
                        {Math.round(candidate.score * 100)}
                      </Badge>
                    )}
                    <span className="ml-auto inline-flex items-center gap-1.5 text-xs font-semibold text-muted">
                      <Clock3 className="size-3.5" aria-hidden="true" />
                      {formatRange(candidate.startSec, candidate.endSec)}
                    </span>
                  </div>

                  <div className="mt-4">
                    <h2 className="text-xl font-black tracking-normal sm:text-2xl">
                      {candidate.title}
                    </h2>
                    <div className="mt-4 rounded-lg border border-border bg-surface-soft p-4">
                      <p className="text-sm font-semibold leading-6 text-foreground">
                        {candidate.hookText}
                      </p>
                    </div>
                    {candidate.reason && (
                      <p className="mt-4 text-sm leading-6 text-muted">
                        <em>{candidate.reason}</em>
                      </p>
                    )}
                    {notes.length > 0 && <p className="mt-3 text-xs leading-5 text-muted">{notes.join(' · ')}</p>}
                  </div>

                  <Accordion type="single" collapsible className="mt-4">
                    <AccordionItem value="transcript" className="border-y">
                      <AccordionTrigger>
                        <span className="inline-flex items-center gap-2">
                          <Quote className="size-4 text-primary" aria-hidden="true" />
                          Lihat kutipan transkrip
                        </span>
                      </AccordionTrigger>
                      <AccordionContent forceMount>
                        <p>{candidate.transcriptSlice}</p>
                      </AccordionContent>
                    </AccordionItem>
                  </Accordion>

                  <div className="mt-auto space-y-2 pt-5">
                    <p className="text-sm text-muted">
                      {'Saran gaya · ' + clipStyleLabel(recommendClipStyle(candidate.title, candidate.hookText))}
                    </p>
                    <CreateClipButton candidateId={candidate.id} resumeClipId={candidate.savedClipId} />
                  </div>
                </CardContent>
              </Card>
            </li>
          )
        })}
      </ol>

      {activeCandidate && (
        <CandidatePreviewModal
          candidate={broken[activeCandidate.id] === activeCandidate.thumbnailUrl
            ? { ...activeCandidate, thumbnailUrl: null }
            : activeCandidate}
          open
          hasPrevious={activeIndex > 0}
          hasNext={activeIndex < listed.length - 1}
          initialClipId={activeCandidate.savedClipId ?? clipIds[activeCandidate.id] ?? null}
          onOpenChange={(open) => {
            if (!open) {
              const id = activeCandidate.id
              setBrowse(null)
              window.setTimeout(() => previewButtons.current.get(id)?.focus(), 0)
            }
          }}
          onPrevious={() => browseTo(activeIndex - 1)}
          onNext={() => browseTo(activeIndex + 1)}
          onClipResolved={rememberClip}
        />
      )}
    </>
  )
}
