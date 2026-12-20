import type { ErrorCode } from '@klipmatic/shared'
import { messageFor } from '@/lib/errorMessages'
import type { WorkerRetryReason } from '@/lib/workerJobs'

export interface JobState {
  status: 'queued' | 'running' | 'done' | 'failed' | 'dead'
  progress: number
  errorCode: string | null
  attempts?: number
  maxAttempts?: number
  runAfter?: string | null
  phase?: string | null
  reason?: string | null
  canRetry?: boolean
  timeout?: WorkerRetryReason | null
}

/**
 * Dipisahkan dari komponen agar dapat diuji tanpa merender React maupun
 * menyambung ke Realtime.
 */
export function progressLabel(job: JobState, nowMs = Date.now()): string {
  if (job.timeout === 'queue_wait') return messageFor('QUEUE_WAIT_TIMEOUT')
  if (job.timeout === 'execution') return messageFor('JOB_EXECUTION_TIMEOUT')
  const attempts=job.attempts ?? 0
  const maximum=Math.min(3,job.maxAttempts ?? 3)
  switch (job.status) {
    case 'queued':
      if (attempts>0 && attempts<maximum && job.runAfter && Number.isFinite(Date.parse(job.runAfter))) {
        const seconds=Math.max(0,Math.ceil((Date.parse(job.runAfter)-nowMs)/1000))
        return `Mencoba ulang (${attempts+1}/${maximum}) · ${seconds>0 ? `${seconds} detik lagi` : 'menunggu giliran'}`
      }
      return 'Menunggu giliran...'
    case 'running':
      if (attempts>1) return `Mencoba ulang (${attempts}/${maximum})${job.progress > 0 ? ` · ${job.progress}%` : ''}`
      if (job.phase==='preparing' || job.phase==='resolving') return 'Menyiapkan video'
      return job.progress > 0 ? `Memproses... ${job.progress}%` : 'Sedang diproses'
    case 'done':
      return 'Selesai'
    case 'failed':
    case 'dead':
      if (['PROXY_AUTH','PROXY_CONFIG','BROWSER_CONFIG','UNSUPPORTED_PLATFORM'].includes(job.reason ?? '')) {
        return 'Konfigurasi pengambilan video perlu diperiksa oleh pengelola.'
      }
      if (job.errorCode==='RESOURCE_LIMIT') return 'Kapasitas pemrosesan belum mencukupi.'
      if (job.errorCode === 'SOURCE_BLOCKED' && job.reason === 'SOURCE_RESTRICTED' && !job.canRetry) {
        return `${messageFor('SOURCE_BLOCKED')} Jika kamu punya file asli, pilih Video baru lalu tempel tautan Google Drive yang bisa diakses Klipmatic.`
      }
      return messageFor((job.errorCode ?? 'INTERNAL') as ErrorCode)
  }
}
