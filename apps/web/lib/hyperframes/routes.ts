import { NextResponse } from 'next/server'
import { currentAppUser } from '../auth/currentUser'
import { withRequestLogging, errorFields } from '../observability'
import { HyperframeError } from './errors'

export interface HyperframeRouteContext { params: Promise<{ path?: string[] }> }

export function hyperframeRoute(handler: (request: Request, path: string[], userId: string) => Promise<Response>) {
  return withRequestLogging<HyperframeRouteContext>('/api/hyperframes/projects', async (request, context, log) => {
    try {
      if (!['GET', 'HEAD'].includes(request.method)) {
        const origin = request.headers.get('origin')
        const appOrigin = process.env.HYPERFRAMES_APP_ORIGIN ?? new URL(request.url).origin
        if (origin && origin !== appOrigin) throw new HyperframeError('ORIGIN_DENIED', 'Kirim permintaan dari halaman project.', 403)
      }
      const user = await currentAppUser()
      if (!user) throw new HyperframeError('UNAUTHORIZED', 'Silakan masuk dulu.', 401)
      const { path = [] } = await context.params
      const response = await handler(request, path, user.id)
      response.headers.set('Cache-Control', 'private, no-store')
      return response
    } catch (error) {
      if (error instanceof HyperframeError) return NextResponse.json({ error: { code: error.code, message: error.message } }, { status: error.status })
      log.error('hyperframes.request.failed', errorFields(error))
      return NextResponse.json({ error: { code: 'INTERNAL', message: 'The request could not complete. Your saved revisions are still available.' } }, { status: 500 })
    }
  })
}

export async function requestBody(request: Request): Promise<Record<string, any>> {
  const reader = request.body?.getReader()
  if (!reader) throw new HyperframeError('INVALID_REQUEST', 'A request body is required.')
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > 24 * 1024) { await reader.cancel(); throw new HyperframeError('REQUEST_TOO_LARGE', 'This request exceeds the prompt size limit.', 413) }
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
