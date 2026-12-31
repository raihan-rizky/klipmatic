'use client'

import { useEffect, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { Clapperboard, Film, ListVideo, Video } from 'lucide-react'
import { CreateClipButton } from '@/components/CreateClipButton'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { ANALYSIS_STAGE_LABELS, HISTORY_RETENTION_MS, analysisInProgress, historyHref, type AnalysisProgress, type HistoryEntry, type HistoryView } from '@/lib/history'
import { useHistoryProgress } from './useHistoryProgress'

const date = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeZone: 'Asia/Jakarta' })
const clock = new Intl.DateTimeFormat('id-ID', { timeStyle: 'short', timeZone: 'Asia/Jakarta' })
const EDITOR_STATUS = {
  draft: 'Draf proyek',
  working: 'Menyiapkan komposisi',
  ready: 'Siap diedit',
  failed: 'Generasi terhenti',
}
const EMPTY = {
  semua: ['Belum ada riwayat', 'Analisis dan pekerjaan yang kamu simpan akan muncul di sini.', 'Mulai analisis', '/#url-video'],
  analisis: ['Belum ada analisis', 'Tempel link video untuk memulai analisis dan melihat progresnya di sini.', 'Mulai analisis', '/#url-video'],
  editor: ['Belum ada edit tersimpan', 'Edit kandidat klip atau mulai proyek di editor. Pekerjaan yang tersimpan akan muncul di sini.', 'Buka editor', '/editor'],
  video: ['Belum ada video tersimpan', 'Pilih Render MP4 di editor HyperFrames. Video muncul setelah penyimpanan berhasil.', 'Buka editor', '/editor'],
} as const
const ICON = { analysis: ListVideo, clip: Film, editor: Clapperboard, video: Video }

function analysisStatus(progress: AnalysisProgress) {
  if (progress.timeout === 'queue_wait') return 'Waktu tunggu habis'
  if (progress.timeout === 'execution') return 'Waktu pemrosesan habis'
  if (progress.status === 'failed' || progress.status === 'dead') return 'Proses terhenti'
  if (progress.retryAt) return 'Coba ulang pukul ' + clock.format(new Date(progress.retryAt)) + ' WIB'
  if (progress.status === 'queued') return 'Menunggu giliran'
  if (progress.status === 'running') return 'Sedang diproses'
  if (progress.status === 'done') return progress.candidateCount ? 'Analisis selesai' : 'Belum ada kandidat'
  return 'Belum ada proses'
}

function AnalysisRow({ item, progress }: { item: Extract<HistoryEntry, { kind: 'analysis' }>; progress: AnalysisProgress }) {
  const active = analysisInProgress(progress) && !progress.timeout
  const stopped = !!progress.timeout || progress.status === 'failed' || progress.status === 'dead'
  const stage = progress.stage ? ANALYSIS_STAGE_LABELS[progress.stage] : null
  const hasResults = progress.candidateCount > 0
  return <>
    <div aria-live="polite" aria-atomic="true" className="space-y-1">
      <p className={stopped ? 'text-sm font-semibold text-warning' : 'text-sm font-semibold'}>
        <span className="sr-only">{item.title}. </span>
        {stage && (active || stopped) ? stage + ' · ' : ''}{analysisStatus(progress)}
      </p>
      {hasResults && <p className="text-sm text-muted">
        {progress.candidateCount} kandidat tersimpan
        {progress.readyPreviewCount > 0 && ' · ' + progress.readyPreviewCount + ' pratinjau siap'}
        {progress.failedPreviewCount > 0 && ' · ' + progress.failedPreviewCount + ' pratinjau gagal'}
      </p>}
    </div>
    {active && progress.status === 'running' && progress.progress !== null && progress.progress > 0 &&
      <Progress className="mt-1.5 max-w-48" value={progress.progress} aria-label={'Progres ' + (stage ?? 'analisis') + ' ' + item.title} />}
  </>
}

function useRecentHistory(items: HistoryEntry[]) {
  const [cutoff, setCutoff] = useState(-Infinity)
  useEffect(() => {
    const times = items.map(item => Date.parse(item.activityAt))
    let timer: number | undefined
    function update() {
      window.clearTimeout(timer)
      const oldestAllowed = Date.now() - HISTORY_RETENTION_MS
      setCutoff(oldestAllowed)
      const next = Math.min(...times.filter(time => time > oldestAllowed))
      if (Number.isFinite(next)) timer = window.setTimeout(update, Math.min(next - oldestAllowed, HISTORY_RETENTION_MS))
    }
    update()
    document.addEventListener('visibilitychange', update)
    window.addEventListener('pageshow', update)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', update)
      window.removeEventListener('pageshow', update)
    }
  }, [items])
  return items.filter(item => Date.parse(item.activityAt) > cutoff)
}

export function HistoryList({ items, view }: { items: HistoryEntry[]; view: HistoryView }) {
  const recentItems = useRecentHistory(items)
  const { progress, connection } = useHistoryProgress(recentItems)
  const [player, setPlayer] = useState<string | null>(null)
  const [videoError, setVideoError] = useState(false)
  if (!recentItems.length) {
    const [title, description, action, href] = EMPTY[view]
    return <div className="space-y-3 border-t border-border py-6">
      <h2 className="font-bold">{title}</h2>
      <p className="max-w-md text-sm leading-6 text-muted">{description}</p>
      <Button asChild variant="secondary" size="sm"><Link href={href}>{action}</Link></Button>
    </div>
  }

  return <>
    {view === 'video' && <p className="text-sm text-muted">Di sini kamu bisa memutar dan mengunduh MP4 yang disimpan dari editor HyperFrames.</p>}
    {connection === 'reconnecting' && <p role="status" className="text-sm text-warning">Menyambung kembali. Progres terakhir tetap ditampilkan.</p>}
    {connection === 'sign-in' && <p role="status" className="text-sm text-warning">
      <Link className="underline" href={'/login?' + new URLSearchParams({ returnTo: historyHref(view) })}>Masuk lagi</Link> untuk memperbarui progres.
    </p>}
    <ol className="divide-y divide-border border-y border-border bg-surface/85">
      {recentItems.map(item => {
        const Icon = ICON[item.kind]
        const key = (item.kind === 'video' && item.legacy ? 'legacy' : item.kind) + '-' + item.id
        const analysis = item.kind === 'analysis' ? progress.get(item.id) ?? item.progress : null
        const kindLabel = item.kind === 'analysis' ? 'Analisis · ' + item.platform
          : item.kind === 'clip' ? 'Draf klip · ' + item.projectTitle
          : item.kind === 'editor' ? 'Proyek HyperFrames' : 'MP4 · ' + item.projectTitle
        let actions: ReactNode
        if (item.kind === 'video') {
          actions = <>
            <Button type="button" size="sm" variant="secondary" aria-expanded={player === key}
              onClick={() => { setVideoError(false); setPlayer(player === key ? null : key) }}>
              {player === key ? 'Tutup pemutar' : 'Putar'}
            </Button>
            <Button asChild size="sm" variant="ghost"><a href={item.downloadUrl}>Unduh MP4</a></Button>
          </>
        } else if (item.kind === 'clip' && item.candidateId) {
          actions = <CreateClipButton candidateId={item.candidateId} resumeClipId={item.id} compact />
        } else {
          const hasResults = analysis && analysis.candidateCount > 0
          const running = analysis && analysisInProgress(analysis) && !analysis.timeout
          actions = <Button asChild variant="secondary" size="sm">
            <Link href={item.href + (hasResults ? '#hasil-klip' : '')}>
              {item.kind !== 'analysis' ? 'Lanjutkan edit' : hasResults ? 'Lihat hasil' : running ? 'Lihat progres' : 'Lihat detail'}
            </Link>
          </Button>
        }
        return (
          <li key={key} className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-3 px-3 py-4 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:items-center sm:gap-x-4 sm:px-5">
            <span aria-hidden="true" className="grid size-9 place-items-center border border-border bg-surface-raised text-muted sm:size-11">
              <Icon className="size-[18px]" />
            </span>
            <div className="min-w-0 space-y-1">
              <p className="break-words text-xs text-muted">{kindLabel} · <time dateTime={item.activityAt}>{date.format(new Date(item.activityAt))}</time></p>
              <h2 className="break-words text-base font-bold sm:text-lg">{item.title}</h2>
              {item.kind === 'analysis' && analysis && <AnalysisRow item={item} progress={analysis} />}
              {item.kind === 'editor' && <p className="text-sm text-muted">
                {EDITOR_STATUS[item.status]}{item.revision !== null ? ' · Versi ' + item.revision : ''}
              </p>}
            </div>
            <div className="col-start-2 flex flex-wrap items-start gap-2 sm:col-start-3 sm:justify-end">{actions}</div>
            {item.kind === 'video' && player === key && (
              <div className="col-span-full space-y-2 border-t border-border pt-3 sm:col-start-2">
                {videoError ? <p role="alert" className="text-sm text-warning">Video belum bisa diputar. Buka ulang pemutar untuk mencoba lagi.</p>
                  : <video aria-label={item.title} controls playsInline preload="metadata" width={item.width} height={item.height}
                    className="max-h-[65vh] max-w-full rounded-sm bg-background object-contain"
                    src={item.videoUrl} onError={() => setVideoError(true)} />}
              </div>
            )}
          </li>
        )
      })}
    </ol>
  </>
}
