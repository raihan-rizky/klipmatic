import type { SourceBundle, RenderResult } from '../../../packages/hyperframes/src/contracts'
import { RUNTIME_ID } from '../../../packages/hyperframes/src/runtimeIdentity'

export interface RendererClient { run(bundle: SourceBundle, stage: 'validate' | 'render'): Promise<RenderResult> }

export class RendererError extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

export function rendererClient(endpoint: string): RendererClient {
  return { async run(bundle, stage) {
    const response = await fetch(new URL('/render', endpoint), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bundle, stage }), signal: AbortSignal.timeout(630_000) })
    const body = await response.json() as RenderResult & { message?: string }
    if (!response.ok) throw new RendererError(response.status === 422 ? 'COMPOSITION_INVALID' : 'RENDER_FAILED', (body.message ?? 'The renderer did not complete.').slice(0, 1500))
    return body
  } }
}

export async function checkRenderer(endpoint: string): Promise<void> {
  const response = await fetch(new URL('/health', endpoint), { signal: AbortSignal.timeout(5000) })
  const health = await response.json() as { ok: boolean; runtime: string; runtimeId: string }
  if (!response.ok || !health.ok || health.runtimeId !== RUNTIME_ID) throw new Error('A compatible Hyperframes renderer with matching offline fonts is required.')
}
