import { NextResponse } from 'next/server'
import { sql } from '@/lib/db'
import { supabaseServer } from '@/lib/supabase/server'
import { currentAppUser } from '@/lib/auth/currentUser'
import { allowance } from '@/lib/generation/allowance'
import { networkAdmission, privateHeaders, sameOrigin, tierFor } from '@/lib/generation/access'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  const user = await currentAppUser()
  const revision = new URL(request.url).searchParams.get('revision')
  const balance = await allowance(sql, user?.id ?? null, revision ?? undefined, user?.operator)
  return NextResponse.json({ balance, owner: user?.id ?? null }, { headers: privateHeaders })
}

export async function POST(request: Request) {
  const error = (message: string, status: number) => NextResponse.json(
    { error: { code: 'SESSION', message } }, { status, headers: privateHeaders })
  if (!sameOrigin(request)) return error('Open the editor to continue.', 403)
  const client = await supabaseServer()
  const { data: { user }, error: authError } = await client.auth.getUser()
  if (user) return NextResponse.json({ owner: user.id }, { headers: privateHeaders })
  if (authError && authError.name !== 'AuthSessionMissingError') return error('Please refresh your session.', 401)
  if (!(await tierFor(sql, true)).access) return error('Guest access is paused. Sign in to continue.', 403)
  if (!await networkAdmission(sql, request, 'signupBurst')) return error('Please try again in a minute.', 429)
  const result = await client.auth.signInAnonymously()
  if (result.error || !result.data.user?.is_anonymous) return error('Could not start a guest session. Try again.', 503)
  return NextResponse.json({ owner: result.data.user.id }, { headers: privateHeaders })
}
