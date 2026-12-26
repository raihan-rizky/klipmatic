import type { ClipPreviewStatus } from './clipTypes'
import type { CandidatePreviewJobView } from './candidatePreviewJobs'

interface ErrorBody {
  error?: { message?: unknown }
}

export async function candidatePreviewJob(candidateId: string, signal: AbortSignal, schedule = false): Promise<CandidatePreviewJobView> {
  const response = await fetch(`/api/candidates/${candidateId}/preview`, {
    method: schedule ? 'POST' : 'GET',
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    cache: 'no-store',
  })
  const body = await response.json().catch(() => ({})) as ErrorBody & Partial<CandidatePreviewJobView>
  if (!response.ok || body.candidateId !== candidateId) {
    throw new Error(typeof body.error?.message === 'string' ? body.error.message : 'Gagal menyiapkan preview.')
  }
  return body as CandidatePreviewJobView
}

export async function createPreviewClip(candidateId: string, signal?: AbortSignal, resumeClipId?: string) {
  const response = await fetch('/api/clips', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ candidateId, clipId: resumeClipId }),
    signal,
  })
  const body = (await response.json().catch(() => ({}))) as ErrorBody & {
    clipId?: unknown
    jobId?: unknown
  }
  if (!response.ok || typeof body.clipId !== 'string') {
    throw new Error(
      typeof body.error?.message === 'string'
        ? body.error.message
        : 'Gagal menyiapkan preview.',
    )
  }
  return {
    clipId: body.clipId,
    jobId: typeof body.jobId === 'string' ? body.jobId : null,
  }
}

export async function promoteCandidateClip(clipId: string, signal?: AbortSignal) {
  const response = await fetch('/api/hyperframes/projects/promote-candidate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ clipId, requestKey: crypto.randomUUID() }),
    signal,
  })
  const body = (await response.json().catch(() => ({}))) as ErrorBody & {
    projectId?: unknown
    revisionId?: unknown
    clipId?: unknown
  }
  if (!response.ok || typeof body.projectId !== 'string' || typeof body.revisionId !== 'string' || body.clipId !== clipId) {
    throw new Error(
      typeof body.error?.message === 'string'
        ? body.error.message
        : 'Gagal membuka editor.',
    )
  }
  return { projectId: body.projectId, revisionId: body.revisionId, clipId }
}

export async function fetchClipPreviewStatus(
  clipId: string,
  signal?: AbortSignal,
  sourceSegment = false,
): Promise<ClipPreviewStatus> {
  const response = await fetch(`/api/clips/${clipId}/preview${sourceSegment ? '?source=segment' : ''}`, {
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000),
    cache: 'no-store',
  })
  const body = (await response.json().catch(() => ({}))) as ErrorBody &
    Partial<ClipPreviewStatus>
  if (!response.ok || body.clipId !== clipId) {
    throw new Error(
      typeof body.error?.message === 'string'
        ? body.error.message
        : 'Gagal memuat preview.',
    )
  }
  return body as ClipPreviewStatus
}
