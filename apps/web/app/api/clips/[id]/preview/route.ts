import { NextResponse } from 'next/server'
import { ClipNotFoundError, loadClipPreview } from '@/lib/clips'
import { sql } from '@/lib/db'
import { errorFields, withRequestLogging } from '@/lib/observability'
import { currentAppUser } from '@/lib/auth/currentUser'
import { clipAllowed } from '@/lib/generation/access'

function missing() {
  return NextResponse.json(
    { error: { code: 'NOT_FOUND', message: 'Preview klip tidak ditemukan.' } },
    { status: 404 },
  )
}

export const GET = withRequestLogging<{ params: Promise<{ id: string }> }>(
  '/api/clips/[id]/preview',
  async (request, ctx, log) => {
  const user = await currentAppUser()
  if (!user) return NextResponse.json({ error: { code: 'UNAUTHORIZED', message: 'Silakan masuk dulu.' } }, { status: 401 })

  try {
    if (!user.operator && !await clipAllowed(sql, user.guest, 'preview')) return missing()
    const { id } = await ctx.params
    const preview = new URL(request.url).searchParams.get('source') === 'segment'
      ? await loadClipPreview(sql, user.id, id, true)
      : await loadClipPreview(sql, user.id, id)
    return NextResponse.json(preview)
  } catch (error) {
    if (error instanceof ClipNotFoundError) return missing()
    log.error('clip.preview.failed', errorFields(error))
    return NextResponse.json(
      { error: { code: 'INTERNAL', message: 'Gagal memuat preview.' } },
      { status: 500 },
    )
  }
  },
)
