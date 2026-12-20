import { NextResponse } from 'next/server'
import { currentAppUser } from '@/lib/auth/currentUser'
import { tierFor } from '@/lib/generation/access'
import { sql } from '@/lib/db'
import { HISTORY_PAGE_SIZE } from '@/lib/history'
import { readAnalysisProgress } from '@/lib/historyQueries'
import { UUID } from '@/lib/hyperframes/errors'
import { errorFields, withRequestLogging } from '@/lib/observability'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }

export const GET = withRequestLogging('/api/history/progress', async (request, _context, log) => {
  const user = await currentAppUser()
  if (!user) return NextResponse.json({ error: 'UNAUTHORIZED' }, { status: 401, headers })
  if (!user.operator && !(await tierFor(sql, user.guest)).history) return NextResponse.json({ error: 'FORBIDDEN' }, { status: 403, headers })
  const ids = new URL(request.url).searchParams.getAll('project')
  if (ids.length > HISTORY_PAGE_SIZE || ids.some(id => !UUID.test(id))) {
    return NextResponse.json({ error: 'INVALID_PROJECTS' }, { status: 400, headers })
  }
  try {
    return NextResponse.json({ progress: await readAnalysisProgress(sql, user.id, [...new Set(ids)]) }, { headers })
  } catch (error) {
    log.error('history.progress.failed', errorFields(error))
    return NextResponse.json({ error: 'INTERNAL' }, { status: 500, headers })
  }
})
