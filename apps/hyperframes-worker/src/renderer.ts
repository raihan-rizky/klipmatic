import type { SourceBundle, RenderResult } from '../../../packages/hyperframes/src/contracts'
import { RUNTIME_ID } from '../../../packages/hyperframes/src/runtimeIdentity'

export interface RendererClient {
  run(bundle: SourceBundle, stage: 'validate' | 'render', signal?: AbortSignal,
      job?: { id: string; attempts: number }): Promise<RenderResult>
}

export class RendererError extends Error {
  constructor(readonly code: string, message: string, readonly cleanupConfirmed = false) { super(message) }
}

export function rendererClient(endpoint: string): RendererClient {
  return {
    async run(bundle, stage, signal, job) {
      const timeout = AbortSignal.timeout(630_000)
      const headers: Record<string, string> = { 'Content-Type': 'application/json' }
      if (job) {
        headers['x-job-id'] = job.id
        headers['x-job-attempt'] = String(job.attempts)
      }
      let response: Response
      let body: RenderResult & { message?: string; code?: string }
      try {
        response = await fetch(new URL('/render', endpoint), {
          method: 'POST', headers, body: JSON.stringify({ bundle, stage }),
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        })
        body = await response.json()
      } catch (error) {
        signal?.throwIfAborted()
        if (timeout.aborted) throw new RendererError('RENDER_TIMEOUT', 'The renderer request timed out.')
        throw error
      }
      if (!response.ok) {
        const deadline = body.code === 'RENDER_TIMEOUT' || body.code === 'RENDER_CLEANUP_TIMEOUT'
        const code = deadline ? 'RENDER_TIMEOUT' : body.code === 'RENDERER_BUSY' ? 'RENDERER_BUSY'
          : response.status === 422 ? 'COMPOSITION_INVALID' : 'RENDER_FAILED'
        throw new RendererError(code, (body.message ?? 'The renderer did not complete.').slice(0, 1500),
          body.code === 'RENDER_TIMEOUT')
      }
      return body
    },
  }
}

export async function checkRenderer(endpoint: string): Promise<boolean> {
  const response = await fetch(new URL('/health', endpoint), { signal: AbortSignal.timeout(5000) })
  const health = await response.json() as { ok: boolean; runtime: string; runtimeId: string; busy?: boolean }
  if (!response.ok || !health.ok || health.runtimeId !== RUNTIME_ID) throw new Error('A compatible Hyperframes renderer with matching offline fonts is required.')
  return health.busy !== true
}
