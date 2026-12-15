import type { Composition } from '../../../../packages/hyperframes/src/layers'

export const BROWSER_LAYER_MAX_BYTES = 105 * 1024 * 1024

export interface BeginLayerExport {
  document: Composition
  requestKey: string
}

export type BrowserLayerStatus = { exportId: string; revisionId: string } & (
  { state: 'active'; expiresAt: string | null } |
  { state: 'retryable' } |
  { state: 'ready'; videoUrl: string; downloadUrl: string }
)

export type BrowserLayerClaim = BrowserLayerStatus | {
  state: 'claimed'; exportId: string; revisionId: string; leaseId: string; expiresAt: string
  document: Composition; images: Record<string, string>
}
