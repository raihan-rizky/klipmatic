import { NextResponse } from 'next/server'
import { ClipNotFoundError, loadClipSegment } from '@/lib/clips'
import { sql } from '@/lib/db'
import { errorFields, withRequestLogging } from '@/lib/observability'
import { currentAppUser } from '@/lib/auth/currentUser'
import { canReadClipSource } from '@/lib/clipSourceAccess'
import { deliverMedia, MediaObjectMissingError } from '@/lib/mediaDelivery'

export const GET = withRequestLogging<{ params: Promise<{ id: string }> }>(
  '/api/clips/[id]/segment',
  async (request, ctx, log) => {
  const user = await currentAppUser()
  if (!user || !await canReadClipSource(sql, user)) {
    return NextResponse.json(
      { error: { code: 'UNAUTHORIZED', message: 'Silakan masuk dulu.' } },
      { status: 401 },
    )
  }

  try {
    const { id } = await ctx.params
    const segment = await loadClipSegment(sql, user.id, id)
    try {
      return await deliverMedia(request, { key: segment.key, bytes: segment.bytes, mimeType: 'video/mp4' })
    } catch (error) {
      if (!(error instanceof MediaObjectMissingError)) throw error
      await sql`delete from media_segments ms using clips cl, clip_candidates c, projects p
        where cl.id = ${id} and cl.candidate_id = c.id and cl.project_id = p.id and p.user_id = ${user.id}
          and ms.source_id = p.source_id and ms.start_sec = c.start_sec and ms.end_sec = c.end_sec
          and ms.r2_key = ${segment.key}`
      throw new ClipNotFoundError()
    }
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 499 })
    if (error instanceof ClipNotFoundError) {
      return NextResponse.json(
        { error: { code: 'NOT_FOUND', message: 'Potongan video tidak ditemukan.' } },
        { status: 404 },
      )
    }
    log.error('clip.segment.failed', errorFields(error))
    return NextResponse.json(
      { error: { code: 'STORAGE_ERROR', message: 'Potongan video gagal dimuat.' } },
      { status: 502 },
    )
  }
  },
)

export const HEAD = GET
