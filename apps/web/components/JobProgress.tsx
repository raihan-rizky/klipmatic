'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Check, Circle, CircleAlert, LoaderCircle } from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import { Button } from '@/components/ui/button'
import { ANALYSIS_STAGE_LABELS } from '@/lib/history'
import type { PublicJob } from '@/lib/projectJobs'
import { WorkerAvailability } from './WorkerAvailability'
import { cn } from '@/lib/utils'
import { type JobState, progressLabel } from './jobProgressLabel'

type PipelineJob = JobState & {
  id: string
  type: PublicJob['type']
  availability?: PublicJob['availability']
}

const PIPELINE_LABELS = [...new Set(Object.values(ANALYSIS_STAGE_LABELS))]

export function JobProgress({ projectId, initialJobId }: { projectId: string; initialJobId?: string }) {
  const [job, setJob] = useState<PipelineJob | null>(null)
  const [pollError, setPollError] = useState<string | null>(null)
  const [initialLoadDone, setInitialLoadDone] = useState(false)
  const [watchVersion, setWatchVersion] = useState(0)
  const [retrying, setRetrying] = useState(false)
  const [retryError, setRetryError] = useState<string | null>(null)
  const [now, setNow] = useState(Date.now())
  const clock = useRef({server:Date.now(),tick:performance.now()})
  const refreshed = useRef(new Set<string>())
  const lastJob = useRef({ projectId, id: initialJobId })
  const retryInFlight = useRef(false)
  const refreshResults = useRouter().refresh

  useEffect(() => {
    if (job?.status !== 'queued') return
    const timer = window.setInterval(() => setNow(clock.current.server+performance.now()-clock.current.tick),1000)
    return () => window.clearInterval(timer)
  }, [job?.status])

  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const abort = new AbortController()

    async function refreshJob() {
      try {
        const response = await fetch(`/api/projects/${projectId}/job`, {
          cache: 'no-store',
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(8000)]),
        })
        if (!response.ok) throw new Error(`JOB_STATUS_${response.status}`)
        const body = await response.json() as {job:PublicJob|null;server_time:string}
        const latest = body.job
        if (!active) return
        setInitialLoadDone(true)
        setPollError(null)
        const serverTime=Date.parse(body.server_time)
        clock.current={server:Number.isFinite(serverTime)?serverTime:Date.now(),tick:performance.now()}
        setNow(clock.current.server)
        if (!latest) {
          setPollError('Status proses belum tersedia. Muat ulang halaman untuk mencoba lagi.')
          return
        }

        setJob({
          id: latest.id,
          type: latest.type,
          status: latest.status,
          progress: latest.progress,
          errorCode: latest.error_code,
          attempts:latest.attempts,
          maxAttempts:latest.max_attempts,
          runAfter:latest.run_after,
          phase:latest.phase,
          reason:latest.reason,
          canRetry:latest.can_retry,
          timeout:latest.timeout,
          availability:latest.availability,
        })

        const previous = lastJob.current
        lastJob.current = { projectId, id: latest.id }
        const stageChanged = previous.projectId === projectId && previous.id && latest.id !== previous.id
        if (latest.status==='done' && !refreshed.current.has(latest.id)) {
          refreshed.current.add(latest.id)
          refreshResults()
        } else if (stageChanged) {
          refreshResults()
        }
        if (latest.status==='queued' || latest.status==='running') timer=setTimeout(refreshJob,latest.timeout ? 10000 : 3000)
      } catch {
        if (active) {
          setInitialLoadDone(true)
          setPollError('Status proses gagal dimuat. Muat ulang halaman untuk mencoba lagi.')
          timer=setTimeout(refreshJob,3000)
        }
      }
    }

    void refreshJob()

    return () => {
      active = false
      abort.abort()
      clearTimeout(timer)
    }
  }, [projectId, watchVersion, refreshResults])

  async function retry() {
    if (!job?.canRetry || retryInFlight.current) return
    retryInFlight.current=true
    setRetrying(true)
    setRetryError(null)
    try {
      const response=await fetch(`/api/projects/${projectId}/retry`,{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify(job.timeout ? {jobId:job.id,reason:job.timeout} : {jobId:job.id}),
        signal:AbortSignal.timeout(15000),
      })
      if (!response.ok) {
        setRetryError(response.status===409 ? 'Tahap proyek sudah berubah. Status diperbarui.' : 'Permintaan belum berhasil. Coba lagi.')
      }
      if (response.ok || response.status===409) setWatchVersion(value=>value+1)
    } catch {
      setRetryError('Koneksi terputus. Coba lagi.')
    } finally {
      retryInFlight.current=false
      setRetrying(false)
    }
  }

  if (!job && !initialLoadDone) {
    return (
      <Card>
        <CardContent className="space-y-4 pt-5 sm:pt-6">
          <p className="sr-only" role="status">Memuat status...</p>
          <Skeleton className="h-5 w-48" />
          <Skeleton className="h-2.5 w-full" />
          <Skeleton className="h-16 w-full" />
        </CardContent>
      </Card>
    )
  }

  if (!job) {
    return (
      <Card className="border-danger/35">
        <CardContent className="pt-5 sm:pt-6">
          <p role="alert" className="font-bold text-danger">
            {pollError ?? 'Status proses belum tersedia.'}
          </p>
        </CardContent>
      </Card>
    )
  }

  const failed = Boolean(job.timeout) || job.status === 'failed' || job.status === 'dead'
  const deferredWait = ['CAPTION_RATE_LIMIT', 'PROVIDER_WAIT', 'LOCAL_CAPACITY'].includes(job.reason ?? '')
  const scheduledRetry = !failed && job.status === 'queued' && job.phase === 'retry_wait' &&
    !deferredWait && job.errorCode !== null &&
    job.errorCode !== 'JOB_EXECUTION_TIMEOUT' && job.errorCode !== 'WORKER_LOST'
  const currentIndex = PIPELINE_LABELS.indexOf(ANALYSIS_STAGE_LABELS[job.type])

  return (
    <Card className={cn(failed && 'border-danger/35')}>
      <CardContent className="pt-5 sm:pt-6">
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-xs font-black uppercase tracking-[0.16em] text-primary">
              {failed ? 'Proses terhenti' : job.status==='done' ? 'Analisis selesai' : 'Progres analisis'}
            </p>
            <p role="status" className={cn('mt-1 font-bold', failed && 'text-danger')}>
              {progressLabel(job,now)}
            </p>
          </div>
          {!failed && job.status === 'running' && job.progress > 0 && (
            <span className="font-mono text-sm font-bold text-primary">{job.progress}%</span>
          )}
        </div>
        {scheduledRetry && <p className="mt-2 text-sm text-muted">
          Jeda coba ulang biasanya 15 detik. Jika penyedia layanan meminta jeda lebih lama, hitung mundur mengikuti waktu tersebut.
        </p>}
        {(job.status === 'queued' || job.status === 'running') && job.availability &&
          <WorkerAvailability snapshot={job.availability} className="mt-2" />}
        {!failed && job.status === 'running' && job.progress > 0 &&
          <Progress className="mt-4" value={job.progress} aria-label="Progres tahap saat ini" />}
        {pollError && <p role="alert" className="mt-3 text-sm text-danger">{pollError}</p>}
        {retryError && <p role="alert" className="mt-3 text-sm text-danger">{retryError}</p>}
        {failed && <div className="mt-4 flex gap-3">
          {job.canRetry ? <Button onClick={() => void retry()} disabled={retrying}>
            {retrying ? 'Menyiapkan ulang…' : 'Coba lagi'}
          </Button> : ['BYOK_INVALID','LLM_BAD_OUTPUT'].includes(job.errorCode ?? '') ?
            <Button asChild variant="secondary"><Link href="/settings/keys">Buka Pengaturan API Key</Link></Button> :
            <Button asChild variant="secondary"><Link href="/">Video baru</Link></Button>}
        </div>}

        <ol className="mt-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {PIPELINE_LABELS.map((label, index) => {
            const complete = index < currentIndex || (index === currentIndex && job.status === 'done')
            const active = index === currentIndex && !complete
            const stageFailed = active && failed
            const Icon = complete ? Check : stageFailed ? CircleAlert : active ? LoaderCircle : Circle
            return (
              <li
                key={label}
                className={cn(
                  'flex min-h-16 items-center gap-3 rounded-lg border border-border bg-background/40 px-3 py-3 text-sm font-bold text-muted',
                  (active || complete) && 'border-primary/20 text-foreground',
                  stageFailed && 'border-danger/30 text-danger',
                )}
              >
                <span
                  className={cn(
                    'flex size-8 shrink-0 items-center justify-center rounded-full bg-surface-soft',
                    complete && 'bg-primary text-primary-foreground',
                    active && !stageFailed && 'text-primary',
                  )}
                >
                  <Icon
                    className={cn('size-4', active && !stageFailed && 'animate-spin')}
                    aria-hidden="true"
                  />
                </span>
                {label}
              </li>
            )
          })}
        </ol>
      </CardContent>
    </Card>
  )
}
