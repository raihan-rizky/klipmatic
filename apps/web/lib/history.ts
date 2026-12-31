import type { PublicJob } from './projectJobs'

export const HISTORY_VIEWS = ['semua', 'analisis', 'editor', 'video'] as const
export type HistoryView = (typeof HISTORY_VIEWS)[number]
export const HISTORY_PAGE_SIZE = 20
export const HISTORY_RETENTION_DAYS = 3
export const HISTORY_RETENTION_MS = HISTORY_RETENTION_DAYS * 24 * 60 * 60 * 1000

export function isHistoryView(value: unknown): value is HistoryView {
  return typeof value === 'string' && HISTORY_VIEWS.some(view => view === value)
}

export function historyHref(view: HistoryView = 'semua', after?: string | null) {
  const query = new URLSearchParams()
  if (view !== 'semua') query.set('view', view)
  if (after) query.set('after', after)
  return query.size ? '/projects?' + query : '/projects'
}

export interface AnalysisProgress {
  projectId: string
  stage: PublicJob['type'] | null
  status: PublicJob['status'] | null
  progress: number | null
  timeout: PublicJob['timeout']
  retryAt: string | null
  candidateCount: number
  readyPreviewCount: number
  failedPreviewCount: number
  activePreviewCount?: number
}

interface Entry {
  id: string
  projectId: string
  title: string
  activityAt: string
  href: string
}

export type HistoryEntry =
  | (Entry & { kind: 'analysis'; platform: string; progress: AnalysisProgress })
  | (Entry & { kind: 'clip'; candidateId: string | null; projectTitle: string })
  | (Entry & { kind: 'editor'; revision: number | null; status: 'draft' | 'working' | 'ready' | 'failed' })
  | (Entry & { kind: 'video'; legacy: boolean; projectTitle: string; videoUrl: string; downloadUrl: string; width: number; height: number })

export type HistoryPage = { items: HistoryEntry[]; nextCursor: string | null }

export const VIDEO_PLATFORMS: Record<string, string> = {
  youtube: 'YouTube',
  tiktok: 'TikTok',
  gdrive: 'Google Drive',
  instagram: 'Instagram',
  facebook: 'Facebook',
  twitter: 'X',
  vimeo: 'Vimeo',
}

export const ANALYSIS_STAGE_LABELS = {
  ingest: 'Ambil video',
  transcribe: 'Transkripsi',
  analyze: 'Cari highlight',
  prepare_thumbnails: 'Siapkan pratinjau',
  render_previews: 'Siapkan pratinjau',
} satisfies Record<PublicJob['type'], string>

export function analysisInProgress(progress: AnalysisProgress) {
  return progress.status === 'queued' || progress.status === 'running'
}

export function needsProgressRefresh(progress: AnalysisProgress) {
  return analysisInProgress(progress) || (progress.activePreviewCount ?? 0) > 0
}
