import type { Sql } from 'postgres'
import { DEFAULT_EDIT_SPEC } from '@klipmatic/engine'

export interface CandidateView {
  id: string
  rank: number
  startSec: number
  endSec: number
  score: number
  title: string
  hookText: string
  reason: string | null
  transcriptSlice: string
  thumbnailStatus: 'pending' | 'ready' | 'failed'
  thumbnailUrl: string | null
  previewStatus: CandidatePreviewStatus
  previewUrl: string | null
  sourcePreviewUrl?: string
  analysisOrigin?: 'transcript_fallback'
  mediaEvidence?: { shotChanges?: number; leadingSilenceSec?: number }
  previewOnDemand?: boolean
  savedClipId?: string
}

export type PipelineJobStatus = 'queued' | 'running' | 'done' | 'failed' | 'dead'
export type CandidatePreviewStatus = 'deferred' | 'pending' | 'rendering' | 'ready' | 'failed'

export function candidatePreviewStatus(stored: CandidatePreviewStatus, job?: PipelineJobStatus | null): CandidatePreviewStatus {
  if (stored === 'ready') return stored
  if (job === 'queued') return 'pending'
  if (job === 'running') return 'rendering'
  if (job) return 'failed'
  return stored
}

export class CandidateNotFoundError extends Error {}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function savedCandidateDrafts(sql: Sql, userId: string) {
  const seed = sql.json(JSON.parse(JSON.stringify(DEFAULT_EDIT_SPEC)))
  return sql`
    select * from (
      select cl.id, cl.project_id, cl.candidate_id,
        greatest(editor_asset.created_at, case
          when cl.edit_version > 0 or cl.edit_spec not in ('{}'::jsonb, ${seed}::jsonb)
          then coalesce(cl.updated_at, cl.created_at)
        end) as saved_at
      from clips cl
      join projects p on p.id = cl.project_id and p.kind = 'clipper' and p.user_id = ${userId}
      left join media_assets editor_asset on editor_asset.candidate_clip_id = cl.id
        and editor_asset.source = 'candidate' and editor_asset.project_id = p.id and editor_asset.user_id = p.user_id
      where cl.candidate_id is not null
    ) draft where saved_at is not null`
}

/**
 * Filter kepemilikan ditulis eksplisit lewat join ke projects. Route ini
 * memakai koneksi pemilik tabel yang melewati RLS, jadi RLS tidak boleh
 * dijadikan satu-satunya penjaga di jalur ini.
 */
export async function listCandidates(
  sql: Sql,
  userId: string,
  projectId: string,
  allowSource = false,
): Promise<CandidateView[]> {
  // projectId berasal dari segmen URL yang cocok dengan string apa pun.
  // Postgres menolak bind uuid yang tidak berbentuk (22P02) dan halaman
  // berubah jadi error 500, padahal id yang tidak dikenal semestinya berujung
  // daftar kosong seperti uuid asing lain.
  if (!UUID_RE.test(projectId)) return []

  const rows = await sql`
    select c.id, c.start_sec, c.end_sec, c.score, c.title, c.hook_text,
           c.reason, c.transcript_slice, c.thumbnail_status,
           c.thumbnail_r2_key, s.thumbnail_url as source_thumbnail_url,
           c.preview_status, c.preview_r2_key, c.analysis_evidence, preview.status as preview_job_status, saved.id as saved_clip_id,
           (${allowSource} and exists (select 1 from media_segments ms where ms.source_id = p.source_id
             and ms.start_sec = c.start_sec and ms.end_sec = c.end_sec and ms.expires_at > now()
             and not ms.is_fixture and ms.bytes > 0)) as source_ready
      from clip_candidates c
      join projects p on p.id = c.project_id
      join sources s on s.id = p.source_id
      left join lateral (
        select j.status from jobs j
        where j.project_id = p.id and j.user_id = p.user_id and j.type = 'render_candidate_preview'
          and j.payload->>'candidate_id' = c.id::text
        order by (j.status in ('queued','running')) desc, j.created_at desc, j.id desc limit 1
      ) preview on true
      left join lateral (
        select draft.id from (${savedCandidateDrafts(sql, userId)}) draft
        where draft.project_id = p.id and draft.candidate_id = c.id
        order by draft.saved_at desc, draft.id desc limit 1
      ) saved on true
     where c.project_id = ${projectId} and p.user_id = ${userId}
     order by c.score desc, c.start_sec asc, c.id
     limit 10
  `
  // Kolom numeric datang sebagai string dari driver: presisi arbitrer tidak
  // muat di double. Konversi dilakukan di sini supaya pemanggil tidak pernah
  // menerima string yang diam-diam ikut operasi aritmetika.
  return rows.map((r, index) => ({
    id: r.id as string,
    rank: index + 1,
    startSec: Number(r.start_sec),
    endSec: Number(r.end_sec),
    score: Number(r.score),
    title: r.title as string,
    hookText: r.hook_text as string,
    reason: (r.reason as string | null) ?? null,
    transcriptSlice: r.transcript_slice as string,
    thumbnailStatus: r.thumbnail_status as CandidateView['thumbnailStatus'],
    thumbnailUrl:
      r.thumbnail_status === 'ready' && r.thumbnail_r2_key
        ? `/api/candidates/${r.id as string}/thumbnail`
        : ((r.source_thumbnail_url as string | null) ?? null),
    previewStatus: candidatePreviewStatus(r.preview_status as CandidatePreviewStatus, r.preview_job_status as PipelineJobStatus | null),
    ...(r.preview_status === 'deferred' || r.preview_job_status ? { previewOnDemand: true } : {}),
    previewUrl:
      r.preview_status === 'ready' && r.preview_r2_key
        ? `/api/candidates/${r.id as string}/preview-file`
        : null,
    ...(r.source_ready ? { sourcePreviewUrl: candidateSourceUrl(String(r.id)) } : {}),
    ...(r.analysis_evidence?.origin === 'transcript_fallback' ? { analysisOrigin: 'transcript_fallback' as const } : {}),
    ...candidateMediaEvidence(r.analysis_evidence),
    ...(r.saved_clip_id ? { savedClipId: String(r.saved_clip_id) } : {}),
  }))
}

function candidateMediaEvidence(input: unknown): Pick<CandidateView, 'mediaEvidence'> {
  const media = (input as { media?: { video?: { shotChanges?: unknown }; audio?: { leadingSilenceSec?: unknown } } } | null)?.media
  const shotChanges = media?.video?.shotChanges
  const leadingSilenceSec = media?.audio?.leadingSilenceSec
  const evidence: NonNullable<CandidateView['mediaEvidence']> = {}
  if (typeof shotChanges === 'number' && Number.isSafeInteger(shotChanges) && shotChanges >= 0) evidence.shotChanges = shotChanges
  if (typeof leadingSilenceSec === 'number' && Number.isFinite(leadingSilenceSec) && leadingSilenceSec > 0) evidence.leadingSilenceSec = leadingSilenceSec
  return Object.keys(evidence).length ? { mediaEvidence: evidence } : {}
}

export function candidateSourceUrl(candidateId: string): string {
  return `/api/candidates/${candidateId}/source-file`
}

export async function loadCandidateSourceFile(sql: Sql, userId: string, candidateId: string): Promise<{ key: string; bytes: number }> {
  if (!UUID_RE.test(candidateId)) throw new CandidateNotFoundError()
  const [row] = await sql`
    select ms.r2_key, ms.bytes
      from clip_candidates c join projects p on p.id = c.project_id
      join media_segments ms on ms.source_id = p.source_id and ms.start_sec = c.start_sec and ms.end_sec = c.end_sec
     where c.id = ${candidateId} and p.user_id = ${userId} and p.kind = 'clipper'
       and ms.expires_at > now() and not ms.is_fixture and ms.bytes > 0`
  if (!row) throw new CandidateNotFoundError()
  return { key: String(row.r2_key), bytes: Number(row.bytes) }
}

export async function latestThumbnailJobStatus(
  sql: Sql,
  userId: string,
  projectId: string,
): Promise<PipelineJobStatus | null> {
  if (!UUID_RE.test(projectId)) return null

  const rows = await sql`
    select j.status
      from jobs j
      join projects p on p.id = j.project_id
     where j.project_id = ${projectId}
       and j.type = 'prepare_thumbnails'
       and p.user_id = ${userId}
     order by j.created_at desc
     limit 1
  `
  return (rows[0]?.status as PipelineJobStatus | undefined) ?? null
}

export async function loadCandidateThumbnail(
  sql: Sql,
  userId: string,
  candidateId: string,
): Promise<{ key: string }> {
  if (!UUID_RE.test(candidateId)) throw new CandidateNotFoundError()

  const rows = await sql`
    select c.thumbnail_r2_key
      from clip_candidates c
      join projects p on p.id = c.project_id
     where c.id = ${candidateId}
       and c.thumbnail_status = 'ready'
       and c.thumbnail_r2_key is not null
       and p.user_id = ${userId}
     limit 1
  `
  const key = rows[0]?.thumbnail_r2_key as string | undefined
  if (!key) throw new CandidateNotFoundError()
  return { key }
}

export async function loadCandidatePreviewFile(
  sql: Sql,
  userId: string,
  candidateId: string,
): Promise<{ key: string }> {
  if (!UUID_RE.test(candidateId)) throw new CandidateNotFoundError()

  const rows = await sql`
    select c.preview_r2_key
      from clip_candidates c
      join projects p on p.id = c.project_id
     where c.id = ${candidateId}
       and c.preview_status = 'ready'
       and c.preview_r2_key is not null
       and p.user_id = ${userId}
     limit 1
  `
  const key = rows[0]?.preview_r2_key as string | undefined
  if (!key) throw new CandidateNotFoundError()
  return { key }
}

function mmss(totalSec: number): string {
  const m = Math.floor(totalSec / 60)
  const s = Math.floor(totalSec % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}

export function formatRange(startSec: number, endSec: number): string {
  // start_sec/end_sec bertipe numeric(10,3), jadi pecahan itu nyata. Durasi
  // dihitung dari detik yang sudah dibulatkan ke bawah — sama dengan yang
  // dicetak di rentangnya — supaya rentang dan label durasi tidak pernah
  // berbeda satu detik.
  const start = Math.floor(startSec)
  const end = Math.floor(endSec)
  return `${mmss(start)} – ${mmss(end)} (${end - start} detik)`
}

export type ProjectViewState = 'progress' | 'no-job' | 'results'

export function projectViewState(args: {
  hasActiveJob: boolean
  candidateCount: number
  thumbnailJobStatus?: PipelineJobStatus | null
  pipelineJobStatus?: PipelineJobStatus | null
}): ProjectViewState {
  if (args.pipelineJobStatus === 'done') return args.candidateCount > 0 ? 'results' : 'no-job'
  if (args.pipelineJobStatus) return 'progress'
  if (args.thumbnailJobStatus === 'queued' || args.thumbnailJobStatus === 'running') {
    return 'progress'
  }
  if (args.candidateCount > 0) return 'results'
  return args.hasActiveJob ? 'progress' : 'no-job'
}
