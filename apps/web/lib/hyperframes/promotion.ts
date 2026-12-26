import type { Sql } from 'postgres'
import { DEFAULT_DRAFT } from './types'
import { HyperframeError, notFound, requireId } from './errors'
import { finishRequest, reserveRequest } from './requests'

export type CandidatePromotionResult = {
  projectId: string
  revisionId: string
  clipId: string
  created: boolean
}

export async function findCandidatePromotion(
  sql: Sql,
  userId: string,
  clipId: string,
): Promise<{ projectId: string; revisionId: string } | null> {
  requireId(clipId)
  const [row] = await sql`
    select r.project_id, r.id
      from hyperframe_revisions r
      join clips cl on cl.id = r.imported_clip_id and cl.id = ${clipId} and cl.candidate_id is not null
      join projects clip_project on clip_project.id = cl.project_id
        and clip_project.user_id = ${userId} and clip_project.kind = 'clipper'
      join projects hyperframe_project on hyperframe_project.id = r.project_id
        and hyperframe_project.user_id = ${userId} and hyperframe_project.kind = 'hyperframes'
     limit 1`
  return row ? { projectId: String(row.project_id), revisionId: String(row.id) } : null
}

export async function promoteCandidateClip(
  sql: Sql,
  userId: string,
  clipId: string,
  requestKey: string,
): Promise<CandidatePromotionResult> {
  requireId(clipId)
  requireId(requestKey)

  return sql.begin(async tx => {
    const request = await reserveRequest(tx, userId, requestKey, 'promote-candidate', { clipId })
    if (request.result) {
      const [owned] = await tx`
        select r.project_id, r.id, r.imported_clip_id
          from hyperframe_revisions r
          join hyperframe_projects h on h.project_id = r.project_id
          join projects p on p.id = h.project_id
         where r.project_id = ${request.result.projectId}
           and r.id = ${request.result.revisionId}
           and r.imported_clip_id = ${clipId}
           and p.user_id = ${userId}
           and p.kind = 'hyperframes'`
      if (!owned) notFound()
      return {
        projectId: String(owned.project_id),
        revisionId: String(owned.id),
        clipId,
        created: false,
      }
    }

    const [clip] = await tx`
      select cl.id, c.title
        from clips cl
        join clip_candidates c on c.id = cl.candidate_id and c.project_id = cl.project_id
        join projects p on p.id = cl.project_id
       where cl.id = ${clipId}
         and cl.candidate_id is not null
         and cl.origin_revision_id is null
         and cl.origin_export_id is null
         and p.user_id = ${userId}
         and p.kind = 'clipper'
       for update of cl`
    if (!clip) throw new HyperframeError('NOT_FOUND', 'This clip was not found.', 404)

    const [existing] = await tx`
      select r.project_id, r.id
        from hyperframe_revisions r
        join hyperframe_projects h on h.project_id = r.project_id
        join projects p on p.id = h.project_id
       where r.imported_clip_id = ${clipId}
         and p.user_id = ${userId}
         and p.kind = 'hyperframes'
       limit 1`
    if (existing) {
      const result = {
        projectId: String(existing.project_id),
        revisionId: String(existing.id),
        clipId,
        created: false,
      }
      await finishRequest(tx, request.id, result.projectId, result)
      return result
    }

    await tx`insert into profiles (user_id) values (${userId}) on conflict (user_id) do nothing`
    const [project] = await tx`
      insert into projects (user_id, kind, title)
      values (${userId}, 'hyperframes', ${String(clip.title).trim().slice(0, 80) || 'Untitled motion'})
      returning id`
    const projectId = String(project!.id)
    await tx`insert into hyperframe_projects (project_id, draft) values
      (${projectId}, ${tx.json(JSON.parse(JSON.stringify(DEFAULT_DRAFT)))})`
    const [revision] = await tx`
      insert into hyperframe_revisions (
        project_id, number, input, imported_clip_id, source_status, render_status
      ) values (
        ${projectId}, 1, ${tx.json(JSON.parse(JSON.stringify(DEFAULT_DRAFT)))}, ${clipId}, 'pending', 'pending'
      ) returning id`
    const revisionId = String(revision!.id)
    await tx`
      update hyperframe_projects
         set selected_revision_id = ${revisionId}, updated_at = now()
       where project_id = ${projectId}`
    const result = { projectId, revisionId, clipId, created: true }
    await finishRequest(tx, request.id, projectId, result)
    return result
  }) as Promise<CandidatePromotionResult>
}
