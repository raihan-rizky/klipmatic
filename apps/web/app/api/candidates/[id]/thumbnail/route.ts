import { NextResponse } from 'next/server'
import { CandidateNotFoundError, loadCandidateThumbnail } from '@/lib/candidates'
import { sql } from '@/lib/db'
import { errorFields, withRequestLogging } from '@/lib/observability'
import { signedR2Get } from '@/lib/r2'
import { currentAppUser } from '@/lib/auth/currentUser'

export const GET = withRequestLogging<{ params: Promise<{ id: string }> }>(
  '/api/candidates/[id]/thumbnail',
  async (request, ctx, log) => {
  const user = await currentAppUser()
  if (!user) return NextResponse.json({ error: { code: 'UNAUTHORIZED', message: 'Silakan masuk dulu.' } }, { status: 401 })

  try {
    const { id } = await ctx.params
    const thumbnail = await loadCandidateThumbnail(sql, user.id, id)
    const upstream = await fetch(await signedR2Get(thumbnail.key), { cache: 'no-store', signal: request.signal })
    if (upstream.status === 404) {
      await upstream.body?.cancel()
      await sql`update clip_candidates c set thumbnail_status = 'failed', thumbnail_r2_key = null
        from projects p where c.id = ${id} and p.id = c.project_id and p.user_id = ${user.id}
          and c.thumbnail_status = 'ready' and c.thumbnail_r2_key = ${thumbnail.key}`
      throw new CandidateNotFoundError()
    }
    if (!upstream.ok || !upstream.body) {
      throw new Error(`R2 mengembalikan status ${upstream.status}`)
    }

    const headers: Record<string, string> = {
      'cache-control': 'private, max-age=3600',
      'content-type': upstream.headers.get('content-type') ?? 'image/webp',
    }
    const contentLength = upstream.headers.get('content-length')
    if (contentLength) headers['content-length'] = contentLength

    return new NextResponse(upstream.body, { status: 200, headers })
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 499 })
    if (error instanceof CandidateNotFoundError) {
      return NextResponse.json(
        { error: { code: 'NOT_FOUND', message: 'Thumbnail kandidat tidak ditemukan.' } },
        { status: 404 },
      )
    }
    log.error('candidate.thumbnail.failed', errorFields(error))
    return NextResponse.json(
      { error: { code: 'STORAGE_ERROR', message: 'Thumbnail gagal dimuat.' } },
      { status: 502 },
    )
  }
  },
)
