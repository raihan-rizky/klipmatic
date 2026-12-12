import type { Sql } from 'postgres'
import { headR2Object } from '../r2'
import { deliverMedia } from '../mediaDelivery'
import { HyperframeError, notFound, requireId } from './errors'

export async function deliverHyperframeArtifact(sql: Sql, userId: string, projectId: string, revisionId: string, action: string, request: Request): Promise<Response> {
  requireId(projectId)
  requireId(revisionId)
  if (!['poster', 'video', 'download'].includes(action)) notFound()
  const [revision] = await sql`select r.number, r.source_status, r.render_status, r.poster_key, r.video_key, ma.bytes from hyperframe_revisions r join projects p on p.id = r.project_id left join media_assets ma on ma.revision_id = r.id and ma.project_id = p.id and ma.user_id = p.user_id and ma.status = 'ready' where r.id = ${revisionId} and p.id = ${projectId} and p.user_id = ${userId}`
  if (!revision) notFound()
  const poster = action === 'poster'
  const key = poster ? revision.poster_key : revision.video_key
  if (!key || (poster ? revision.source_status : revision.render_status) !== 'ready') throw new HyperframeError('ARTIFACT_NOT_READY', 'This revision is still being prepared.', 409)
  const bytes = poster ? (await headR2Object(key)).bytes : Number(revision.bytes)
  if (!Number.isSafeInteger(bytes) || bytes < 1) throw new Error('Stored media metadata is invalid.')
  return deliverMedia(request, { key, bytes, mimeType: poster ? 'image/png' : 'video/mp4' }, action === 'download' ? `hyperframes-v${revision.number}.mp4` : undefined)
}
