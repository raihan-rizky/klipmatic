import type { Sql, TransactionSql } from 'postgres'
import { CandidateNotFoundError, candidatePreviewStatus, candidateSourceUrl, type CandidatePreviewStatus, type PipelineJobStatus } from './candidates'

export interface CandidatePreviewJobView {
  candidateId: string
  jobId: string | null
  status: CandidatePreviewStatus
  url: string | null
  errorCode: string | null
  sourceReady?: boolean
  prerendered?: boolean
}

interface CandidateRow {
  id: string
  source_id: string
  preview_status: CandidatePreviewStatus
  preview_r2_key: string | null
  job_id: string | null
  job_status: PipelineJobStatus | null
  error_code: string | null
  batch_active: boolean
  source_ready: boolean
}

type Db = Sql | TransactionSql
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const INTERACTIVE_PRIORITY = 10

async function ownedCandidate(sql: Db, userId: string, candidateId: string, allowSource: boolean) {
  if (!UUID.test(candidateId)) throw new CandidateNotFoundError()
  const [candidate] = await sql<CandidateRow[]>`
    select c.id, p.source_id, c.preview_status, c.preview_r2_key,
      preview.id as job_id, preview.status as job_status, preview.error_code,
      coalesce(preview.type = 'render_previews', false) as batch_active,
      (${allowSource} and exists (select 1 from media_segments ms where ms.source_id = p.source_id
        and ms.start_sec = c.start_sec and ms.end_sec = c.end_sec and ms.expires_at > now()
        and not ms.is_fixture and ms.bytes > 0)) as source_ready
    from clip_candidates c join projects p on p.id = c.project_id
    left join lateral (
      select j.id, j.status, j.error_code, j.type from jobs j
      where j.project_id = p.id and j.user_id = p.user_id
        and ((j.type = 'render_candidate_preview' and j.payload->>'candidate_id' = c.id::text)
          or (j.type = 'render_previews' and j.status in ('queued','running')
            and c.preview_status in ('pending','rendering') and c.id in (
            select ranked.id from clip_candidates ranked where ranked.project_id = p.id
              order by ranked.score desc, ranked.start_sec, ranked.id limit 10)))
      order by (j.status in ('queued','running')) desc, (j.type = 'render_candidate_preview') desc,
        j.created_at desc, j.id desc limit 1
    ) preview on true
    where c.id = ${candidateId} and p.user_id = ${userId} and p.kind = 'clipper'
  `
  if (!candidate) throw new CandidateNotFoundError()
  return candidate
}

function view(candidate: CandidateRow): CandidatePreviewJobView {
  const storedStatus = candidate.preview_status === 'ready' && !candidate.preview_r2_key
    ? 'deferred' : candidate.preview_status
  if (candidate.source_ready && storedStatus !== 'ready') {
    return { candidateId: candidate.id, jobId: candidate.job_id, status: 'ready',
      url: candidateSourceUrl(candidate.id), errorCode: null, sourceReady: true, prerendered: false }
  }
  const status = candidatePreviewStatus(storedStatus, candidate.job_status)
  return {
    candidateId: candidate.id,
    jobId: candidate.job_id,
    status,
    url: status === 'ready' && candidate.preview_r2_key ? `/api/candidates/${candidate.id}/preview-file` : null,
    errorCode: status === 'failed' ? candidate.error_code ?? 'INTERNAL' : null,
    ...(candidate.source_ready ? { sourceReady: true } : {}),
  }
}

export async function loadCandidatePreviewJob(sql: Sql, userId: string, candidateId: string, allowSource = false) {
  return view(await ownedCandidate(sql, userId, candidateId, allowSource))
}

export async function requestCandidatePreview(sql: Sql, userId: string, candidateId: string, allowSource = false) {
  return sql.begin(async tx => {
    const candidate = await ownedCandidate(tx, userId, candidateId, allowSource)
    if ((candidate.preview_status === 'ready' && candidate.preview_r2_key) || candidate.batch_active) {
      return view(candidate)
    }

    if (candidate.job_status !== 'running' && candidate.job_status !== 'queued') {
      await tx`
        insert into jobs (type, payload, project_id, user_id, priority, created_at)
        select 'render_candidate_preview',
          ${tx.json({ candidate_id: candidate.id, source_id: candidate.source_id })}::jsonb,
          c.project_id, ${userId}::uuid, ${INTERACTIVE_PRIORITY}::integer, clock_timestamp()
        from clip_candidates c where c.id = ${candidate.id}
          and (c.preview_status <> 'ready' or c.preview_r2_key is null)
        on conflict ((payload->>'candidate_id'))
          where type = 'render_candidate_preview' and status in ('queued','running')
        do nothing
      `
    }
    if (candidate.job_status === 'queued') {
      await tx`update jobs set priority = ${INTERACTIVE_PRIORITY} where id = ${candidate.job_id}
        and status = 'queued' and priority < ${INTERACTIVE_PRIORITY}`
    }
    return view(await ownedCandidate(tx, userId, candidateId, allowSource))
  })
}
