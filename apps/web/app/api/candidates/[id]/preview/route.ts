import { NextResponse } from 'next/server'
import { currentAppUser } from '@/lib/auth/currentUser'
import { CandidateNotFoundError } from '@/lib/candidates'
import { canReadClipSource } from '@/lib/clipSourceAccess'
import { loadCandidatePreviewJob, requestCandidatePreview } from '@/lib/candidatePreviewJobs'
import { sql } from '@/lib/db'
import { errorFields, withRequestLogging } from '@/lib/observability'

const headers = { 'Cache-Control': 'private, no-store' }

function previewRoute(schedule: boolean) {
  return withRequestLogging<{ params: Promise<{ id: string }> }>('/api/candidates/[id]/preview', async (_req, ctx, log) => {
    const user = await currentAppUser()
    if (!user) return NextResponse.json({ error: { code: 'UNAUTHORIZED' } }, { status: 401, headers })
    try {
      const { id } = await ctx.params
      const allowSource = await canReadClipSource(sql, user)
      const preview = await (schedule ? requestCandidatePreview : loadCandidatePreviewJob)(sql, user.id, id, allowSource)
      const status = schedule && preview.status !== 'ready' ? 202 : 200
      return NextResponse.json(preview, { status, headers })
    } catch (error) {
      if (error instanceof CandidateNotFoundError) {
        return NextResponse.json({ error: { code: 'NOT_FOUND', message: 'Kandidat tidak ditemukan.' } }, { status: 404, headers })
      }
      log.error('candidate.preview.failed', errorFields(error))
      return NextResponse.json({ error: { code: 'INTERNAL', message: 'Gagal menyiapkan preview.' } }, { status: 500, headers })
    }
  })
}

export const GET = previewRoute(false)
export const POST = previewRoute(true)
