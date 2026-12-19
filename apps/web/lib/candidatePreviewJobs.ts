import type { Sql, TransactionSql } from 'postgres'
import { CandidateNotFoundError, candidatePreviewStatus, type CandidatePreviewStatus, type PipelineJobStatus } from './candidates'

export interface CandidatePreviewJobView {
  candidateId: string
  jobId: string | null
  status: CandidatePreviewStatus
  url: string | null
  errorCode: string | null
}

interface CandidateRow {
  id: string
  project_id: string
  source_id: string
  preview_status: CandidatePreviewStatus
  preview_r2_key: string | null
  job_id: string | null
  job_status: PipelineJobStatus | null
  error_code: string | null
}

type Db = Sql | TransactionSql
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const INTERACTIVE_PRIORITY = 10

async function ownedCandidate(sql: Db, userId: string, candidateId: string) {
  if (!UUID.test(candidateId)) throw new CandidateNotFoundError()
  const [candidate] = await sql<CandidateRow[]>`
    select c.id, c.project_id, p.source_id, c.preview_status, c.preview_r2_key,
      preview.id as job_id, preview.status as job_status, preview.error_code
    from clip_candidates c join projects p on p.id = c.project_id
    left join lateral (
      select j.id, j.status, j.error_code from jobs j
      where j.project_id = p.id and j.user_id = p.user_id
        and j.type = 'render_candidate_preview' and j.payload->>'candidate_id' = c.id::text
      order by (j.status in ('queued','running')) desc, j.created_at desc, j.id desc limit 1
    ) preview on true
    where c.id = ${candidateId} and p.user_id = ${userId} and p.kind = 'clipper'
  `
  if (!candidate) throw new CandidateNotFoundError()
  return candidate
}

function view(candidate: CandidateRow): CandidatePreviewJobView {
  const status = candidatePreviewStatus(candidate.preview_status, candidate.job_status)
  return {
    candidateId: candidate.id,
    jobId: candidate.job_id,
    status,
    url: status === 'ready' && candidate.preview_r2_key ? `/api/candidates/${candidate.id}/preview-file` : null,
    errorCode: status === 'failed' ? candidate.error_code ?? 'INTERNAL' : null,
  }
}

export async function loadCandidatePreviewJob(sql: Sql, userId: string, candidateId: string) {
  return view(await ownedCandidate(sql, userId, candidateId))
}

export async function requestCandidatePreview(sql: Sql, userId: string, candidateId: string) {
  return sql.begin(async tx => {
    const candidate = await ownedCandidate(tx, userId, candidateId)
    if (candidate.preview_status === 'ready') return view(candidate)
    if (!candidate.job_id && candidate.preview_status !== 'deferred') throw new CandidateNotFoundError()

    if (candidate.job_status !== 'running' && candidate.job_status !== 'queued') {
      await tx`
        insert into jobs (type, payload, project_id, user_id, priority, created_at)
        select 'render_candidate_preview',
          ${tx.json({ candidate_id: candidate.id, source_id: candidate.source_id })}::jsonb,
          c.project_id, ${userId}::uuid, ${INTERACTIVE_PRIORITY}::integer, clock_timestamp()
        from clip_candidates c where c.id = ${candidate.id} and c.preview_status <> 'ready'
        on conflict ((payload->>'candidate_id'))
          where type = 'render_candidate_preview' and status in ('queued','running')
        do nothing
      `
    }
    if (candidate.job_status === 'queued') {
      await tx`update jobs set priority = ${INTERACTIVE_PRIORITY} where id = ${candidate.job_id}
        and status = 'queued' and priority < ${INTERACTIVE_PRIORITY}`
    }
    return view(await ownedCandidate(tx, userId, candidateId))
  })
}
