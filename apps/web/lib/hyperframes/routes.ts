import { NextResponse } from 'next/server'
import { currentAppUser } from '../auth/currentUser'
import { withRequestLogging, errorFields } from '../observability'
import { HyperframeError } from './errors'
import { sql } from '../db'
import { asCreator } from '../generation/creator'
import { editorAccess, policyFailure, privateHeaders } from '../generation/access'

export interface HyperframeRouteContext { params: Promise<{ path?: string[] }> }

export function hyperframeRoute(handler: (request: Request, path: string[], userId: string) => Promise<Response>) {
  return withRequestLogging<HyperframeRouteContext>('/api/hyperframes/projects', async (request, context, log) => {
    try {
      if (!['GET', 'HEAD'].includes(request.method)) {
        const origin = request.headers.get('origin')
        const requestUrl = new URL(request.url)
        const host = request.headers.get('host') ?? requestUrl.host
        const appOrigin = process.env.HYPERFRAMES_APP_ORIGIN ?? requestUrl.protocol + '//' + host
        if (origin && origin !== appOrigin) throw new HyperframeError('ORIGIN_DENIED', 'Kirim permintaan dari halaman project.', 403)
      }
      const user = await currentAppUser()
      if (!user) throw new HyperframeError('UNAUTHORIZED', 'Silakan masuk dulu.', 401)
      const { path = [] } = await context.params
      if (!user.operator) await editorAccess(sql, request, path, user.guest)
      const response = await asCreator(user, () => handler(request, path, user.id))
      response.headers.set('Cache-Control', 'private, no-store')
      return response
    } catch (error) {
      const problem = error instanceof HyperframeError ? error : policyFailure(error)
      if (problem) return NextResponse.json({ error: { code: problem.code, message: problem.message } }, { status: problem.status, headers: privateHeaders })
      log.error('hyperframes.request.failed', errorFields(error))
      return NextResponse.json({ error: { code: 'INTERNAL', message: 'The request could not complete. Your saved revisions are still available.' } }, { status: 500 })
    }
  })
}

export async function requestBody(request: Request, limit = 24 * 1024): Promise<Record<string, any>> {
  const reader = request.body?.getReader()
  if (!reader) throw new HyperframeError('INVALID_REQUEST', 'A request body is required.')
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > limit) { await reader.cancel(); throw new HyperframeError('REQUEST_TOO_LARGE', 'Permintaan melebihi batas ukuran.', 413) }
    chunks.push(value)
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error()
    return body
  } catch { throw new HyperframeError('INVALID_REQUEST', 'Send a valid JSON request.') }
}

export function requireGenerationEnabled(): void {
  if (process.env.HYPERFRAMES_ENABLED !== 'true') throw new HyperframeError('GENERATION_UNAVAILABLE', 'Video generation is not configured yet. You can keep working on this draft.', 503)
}
