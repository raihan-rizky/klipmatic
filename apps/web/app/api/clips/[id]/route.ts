import { NextResponse } from 'next/server'
import { ClipNotFoundError, loadClipEditor, updateClip } from '@/lib/clips'
import { ClipEditConflictError, ClipEditVersionError, type ClipUpdateInput } from '@/lib/clipEditWrites'
import { sql } from '@/lib/db'
import { errorFields, withRequestLogging } from '@/lib/observability'
import { currentAppUser } from '@/lib/auth/currentUser'
import { clipAllowed } from '@/lib/generation/access'

async function userId(): Promise<string | null> {
  return (await currentAppUser())?.id ?? null
}

function missing() {
  return NextResponse.json(
    { error: { code: 'NOT_FOUND', message: 'Clip tidak ditemukan.' } },
    { status: 404 },
  )
}

export const GET = withRequestLogging<{ params: Promise<{ id: string }> }>(
  '/api/clips/[id]',
  async (_req, ctx, log) => {
  const uid = await userId()
  if (!uid) {
    return NextResponse.json(
      { error: { code: 'UNAUTHORIZED', message: 'Silakan masuk dulu.' } },
      { status: 401 },
    )
  }
  try {
    return NextResponse.json(await loadClipEditor(sql, uid, (await ctx.params).id))
  } catch (error) {
    if (error instanceof ClipNotFoundError) return missing()
    log.error('clip.load.failed', errorFields(error))
    return NextResponse.json(
      { error: { code: 'INTERNAL', message: 'Gagal memuat editor.' } },
      { status: 500 },
    )
  }
  },
)

export const PATCH = withRequestLogging<{ params: Promise<{ id: string }> }>(
  '/api/clips/[id]',
  async (req, ctx, log) => {
  const account = await currentAppUser()
  const uid = account?.id
  if (!uid) {
    return NextResponse.json(
      { error: { code: 'UNAUTHORIZED', message: 'Silakan masuk dulu.' } },
      { status: 401 },
    )
  }
  if (!account.operator && !await clipAllowed(sql, account.guest, 'manual')) {
    return NextResponse.json({ error: { code: 'ACTION_PAUSED', message: 'Edit manual sedang dijeda.' } }, { status: 403 })
  }
  const body = await req.json().catch(() => null) as ClipUpdateInput | null
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: { code: 'INVALID_REQUEST', message: 'Perubahan tidak valid.' } }, { status: 400 })
  }
  try {
    return NextResponse.json(await updateClip(sql, uid, (await ctx.params).id, body))
  } catch (error) {
    if (error instanceof ClipNotFoundError) return missing()
    if (error instanceof ClipEditVersionError) {
      return NextResponse.json({ error: { code: 'INVALID_REQUEST', message: error.message } }, { status: 400 })
    }
    if (error instanceof ClipEditConflictError) {
      return NextResponse.json({ error: { code: 'CLIP_EDIT_CONFLICT', message: error.message }, editVersion: error.editVersion }, { status: 409 })
    }
    log.error('clip.update.failed', errorFields(error))
    return NextResponse.json(
      { error: { code: 'INTERNAL', message: 'Gagal menyimpan perubahan.' } },
      { status: 500 },
    )
  }
  },
)
