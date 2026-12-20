import { NextResponse } from 'next/server'
import { deleteApiKey } from '@/lib/apiKeys'
import { sql } from '@/lib/db'
import { messageFor } from '@/lib/errorMessages'
import { errorFields, withRequestLogging } from '@/lib/observability'
import { currentAppUser } from '@/lib/auth/currentUser'

export async function PATCH(req: Request, ctx: { params: Promise<{id:string}> }) {
  const { sameOrigin } = await import('@/lib/generation/access')
  const { UUID } = await import('@/lib/hyperframes/errors')
  if (!sameOrigin(req)) return new Response(null,{status:403})
  const user = await currentAppUser()
  if (!user || user.guest) return new Response(null,{status:401})
  const {id} = await ctx.params
  const {model} = await req.json().catch(() => ({}))
  if (!UUID.test(id) || typeof model !== 'string' || !model.trim() || model.length > 256) return new Response(null,{status:400})
  const rows = await sql`update api_keys set model=${model.trim()} where user_id=${user.id} and id=${id} returning id`
  return new Response(null,{status:rows.length ? 204 : 404})
}

export const DELETE = withRequestLogging<{ params: Promise<{ id: string }> }>(
  '/api/keys/[id]',
  async (_req, ctx, log) => {
  const user = await currentAppUser()
  if (!user || user.guest) return NextResponse.json({ error: { code: 'UNAUTHORIZED', message: 'Silakan masuk dulu.' } }, { status: 401 })

  const { id } = await ctx.params
  try {
    // Jawaban untuk key milik orang lain sama persis dengan key yang tidak ada,
    // sehingga tidak ada cara menebak id key user lain.
    const ok = await deleteApiKey(sql, user.id, id)
    if (!ok) {
      return NextResponse.json(
        { error: { code: 'NOT_FOUND', message: 'Key tidak ditemukan.' } },
        { status: 404 },
      )
    }
    return NextResponse.json({ deleted: true })
  } catch (e) {
    // Tanpa penjaga ini galat driver keluar sebagai 500 bawaan Next — bentuknya
    // bukan { error: { code, message } } yang dibaca klien, dan jejaknya memuat
    // query beserta parameter.
    log.error('api_key.delete.failed', errorFields(e))
    return NextResponse.json(
      { error: { code: 'INTERNAL', message: messageFor('INTERNAL') } },
      { status: 500 },
    )
  }
  },
)
