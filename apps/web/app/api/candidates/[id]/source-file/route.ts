import { currentAppUser } from '@/lib/auth/currentUser'
import { CandidateNotFoundError, loadCandidateSourceFile } from '@/lib/candidates'
import { canReadClipSource } from '@/lib/clipSourceAccess'
import { sql } from '@/lib/db'
import { deliverMedia, MediaObjectMissingError } from '@/lib/mediaDelivery'
import { errorFields, withRequestLogging } from '@/lib/observability'

export const GET = withRequestLogging<{ params: Promise<{ id: string }> }>(
  '/api/candidates/[id]/source-file',
  async (request, context, log) => {
    const user = await currentAppUser()
    if (!user || !await canReadClipSource(sql, user)) {
      return Response.json({ error: { code: 'UNAUTHORIZED' } }, { status: 401 })
    }
    const { id } = await context.params
    try {
      const segment = await loadCandidateSourceFile(sql, user.id, id)
      try {
        return await deliverMedia(request, { ...segment, mimeType: 'video/mp4' })
      } catch (error) {
        if (!(error instanceof MediaObjectMissingError)) throw error
        await sql`delete from media_segments ms using clip_candidates c, projects p
          where c.id = ${id} and c.project_id = p.id and p.user_id = ${user.id}
            and ms.source_id = p.source_id and ms.start_sec = c.start_sec and ms.end_sec = c.end_sec
            and ms.r2_key = ${segment.key}`
        throw new CandidateNotFoundError()
      }
    } catch (error) {
      if (request.signal.aborted) return new Response(null, { status: 499 })
      if (error instanceof CandidateNotFoundError) {
        return Response.json({ error: { code: 'NOT_FOUND' } }, {
          status: 404,
          headers: { 'cache-control': 'private, no-store' },
        })
      }
      log.error('candidate.source_file.failed', errorFields(error))
      return Response.json({ error: { code: 'STORAGE_ERROR' } }, { status: 502 })
    }
  },
)

export const HEAD = GET
