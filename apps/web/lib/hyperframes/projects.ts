import type { Sql, TransactionSql } from 'postgres'
import { bindOperator } from '../generation/creator'
import { HyperframeError, notFound, requireId } from './errors'
import { reserveRequest, finishRequest } from './requests'
import { validateDraft, requireVersion } from './validation'
import type { HyperframeProjectDto, HyperframeDraft, HyperframeRevisionDto } from './types'
import { ownedWorkerProgress } from '../workerJobs'

export async function lockProject(tx: TransactionSql, userId: string, projectId: string) {
  requireId(projectId)
  await bindOperator(tx, userId)
  const [row] = await tx`select h.*, p.title from hyperframe_projects h join projects p on p.id = h.project_id where p.id = ${projectId} and p.user_id = ${userId} for update of p, h`
  if (!row) notFound()
  return row
}

export async function createHyperframeProject(sql: Sql, userId: string, requestKey: string): Promise<{ projectId: string }> {
  return sql.begin(async tx => {
    await tx`insert into profiles (user_id) values (${userId}) on conflict (user_id) do nothing`
    const request = await reserveRequest(tx, userId, requestKey, 'create', {})
    if (request.result) return request.result
    const [row] = await tx`insert into projects (user_id, kind, title) values (${userId}, 'hyperframes', 'Untitled motion') returning id`
    const projectId = String(row!.id)
    await tx`insert into hyperframe_projects (project_id) values (${projectId})`
    const result = { projectId }
    await finishRequest(tx, request.id, projectId, result)
    return result
  }) as Promise<{ projectId: string }>
}

export async function getHyperframeProject(sql: Sql, userId: string, projectId: string): Promise<HyperframeProjectDto> {
  requireId(projectId)
  const [row] = await sql`select h.*, p.title from hyperframe_projects h join projects p on p.id = h.project_id where p.id = ${projectId} and p.user_id = ${userId}`
  if (!row) notFound()
  const revisions = await sql`select r.*,
    case when imported_owner.id is not null then imported_clip.id else cl.id end as clip_id,
    case when imported_owner.id is not null then 'candidate' when cl.id is not null then 'generated' end as clip_kind,
    s.state as layer_state, s.error_message as layer_error,
    (select request->'personalVideo' from hyperframe_layer_runs latest where latest.revision_id=r.id and request->>'mode'='scene' order by ordinal desc limit 1) as personal_video
    from hyperframe_revisions r left join clips cl on cl.origin_revision_id = r.id and cl.project_id = r.project_id
    left join clips imported_clip on imported_clip.id = nullif(to_jsonb(r)->>'imported_clip_id', '')::uuid
    left join projects imported_owner on imported_owner.id = imported_clip.project_id
      and imported_owner.user_id = ${userId} and imported_owner.kind = 'clipper'
      and imported_clip.candidate_id is not null
    left join hyperframe_layer_scenes s on s.revision_id=r.id where r.project_id = ${projectId} and not (r.input ? 'clipLayerFor') order by r.number desc`
  const workerProgress = row.active_revision_id ? await ownedWorkerProgress(sql, userId, projectId, 'revision_id',
    String(row.active_revision_id), ['hyperframes_generate', 'hyperframes_layers', 'hyperframes_validate', 'hyperframes_render']) : null
  return {
    id: projectId, title: String(row.title), draft: row.draft as HyperframeDraft, draftVersion: Number(row.draft_version),
    activeRevisionId: row.active_revision_id as string | null, selectedRevisionId: row.selected_revision_id as string | null,
    revisions: revisions.map(revision => {
      const base = `/api/hyperframes/projects/${projectId}/revisions/${revision.id}`
      const progress = revision.id === row.active_revision_id ? workerProgress : null
      const errorMessage = revision.error_code === 'BYOK_INVALID'
        ? 'Generasi sebelumnya gagal. Ulangi generasi untuk memakai GPT-6 Luna.'
        : revision.error_message ?? 'This revision could not complete. Retry when you are ready.'
      return {
        id: String(revision.id), number: Number(revision.number), input: revision.input as HyperframeDraft,
        starterVersion: revision.starter?.version ?? null,
        ...(revision.personal_video && {personalVideo:revision.personal_video}),
        sourceStatus: revision.layer_state ?? revision.source_status, renderStatus: revision.render_status,
        posterUrl: revision.source_status === 'ready' ? `${base}/poster` : null,
        videoUrl: revision.render_status === 'ready' ? `${base}/video` : null,
        downloadUrl: revision.render_status === 'ready' ? `${base}/download` : null,
        clipId: revision.clip_id ?? null,
        clipKind: revision.clip_kind ?? null,
        error: progress?.timedOut ? { code: 'JOB_EXECUTION_TIMEOUT', message: 'Waktu pemrosesan habis.' }
          : revision.layer_error ? { code: 'LAYER_GENERATION', message: String(revision.layer_error) }
            : revision.error_code ? { code: String(revision.error_code), message: String(errorMessage) } : null,
        ...(progress ? { workerProgress: { timedOut: progress.timedOut, availability: progress.availability } } : {}),
        ...(revision.layer_state ? { layered: true } : {}),
        createdAt: new Date(revision.created_at).toISOString(),
      } as HyperframeRevisionDto
    }),
  }
}

export async function saveHyperframeDraft(sql: Sql, userId: string, projectId: string, input: HyperframeDraft, expectedVersion: number): Promise<HyperframeProjectDto> {
  const draft = validateDraft(input)
  requireVersion(expectedVersion)
  await sql.begin(async tx => {
    const project = await lockProject(tx, userId, projectId)
    if (project.draft_version !== expectedVersion) throw new HyperframeError('DRAFT_CONFLICT', 'This draft changed in another tab. Reload the saved draft before saving again.', 409)
    if (draft.baseRevisionId) {
      const [base] = await tx`select r.id from hyperframe_revisions r left join hyperframe_layer_scenes s on s.revision_id=r.id
        where r.id=${draft.baseRevisionId} and r.project_id=${projectId}
          and (r.source_status='ready' or s.state='ready' or (${draft.generationMode === 'modules'} and s.revision_id is not null))`
      if (!base) throw new HyperframeError('BASE_NOT_READY', 'Choose a revision with validated source.')
    }
    await tx`update hyperframe_projects set draft = ${tx.json(JSON.parse(JSON.stringify(draft)))}, draft_version = draft_version + 1, updated_at = now() where project_id = ${projectId}`
  })
  return getHyperframeProject(sql, userId, projectId)
}
