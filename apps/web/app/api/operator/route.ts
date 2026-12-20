import { NextResponse } from 'next/server'
import { sql } from '@/lib/db'
import { supabaseServer } from '@/lib/supabase/server'
import { requestBody } from '@/lib/hyperframes/routes'
import { HyperframeError } from '@/lib/hyperframes/errors'
import { acknowledge, isOperator, readOperator, savePolicy } from '@/lib/generation/operator'
import { privateHeaders, sameOrigin } from '@/lib/generation/access'

export const dynamic = 'force-dynamic'

function reply(data: unknown, status = 200) {
  return NextResponse.json(data, { headers: privateHeaders, status })
}

async function operator(request: Request) {
  const deny = () => reply({ error: 'Akses ditolak.' }, 403)
  if (request.method !== 'GET' && !sameOrigin(request)) return deny()
  const user = await supabaseServer().then(client => client.auth.getUser())
    .then(result => result.error ? null : result.data.user).catch(() => null)
  if (!user || !isOperator(user)) return deny()
  try {
    if (request.method === 'POST') {
      const body = await requestBody(request)
      const keys = Object.keys(body).sort().join(',')
      if (keys === 'ack' && typeof body.ack === 'string') await acknowledge(sql, body.ack)
      else if (keys === 'settings,version') await savePolicy(sql, user.id, body.version, body.settings)
      else return reply({ error: 'Periksa pengaturan.' }, 400)
    }
    return reply(await readOperator(sql))
  } catch (error) {
    if (error instanceof HyperframeError) {
      return reply({ error: error.message, current: error.code === 'STALE' ? await readOperator(sql) : undefined }, error.status)
    }
    return reply({ error: 'Gagal memuat pengaturan. Coba lagi.' }, 503)
  }
}

export { operator as GET, operator as POST }
