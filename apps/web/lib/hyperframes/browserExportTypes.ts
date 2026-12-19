import type { Composition } from '../../../../packages/hyperframes/src/layers'

export const BROWSER_LAYER_MAX_BYTES = 105 * 1024 * 1024
export const BROWSER_LAYER_MULTIPART_THRESHOLD = 16 * 1024 * 1024
export const BROWSER_LAYER_PART_BYTES = 8 * 1024 * 1024

export interface BeginLayerExport {
  document: Composition
  requestKey: string
}

export type BrowserLayerStatus = { exportId: string; revisionId: string } & (
  { state: 'active'; expiresAt: string | null } |
  { state: 'retryable' } |
  { state: 'ready'; videoUrl: string; downloadUrl: string }
)

export type BrowserLayerLease = {
  state: 'claimed'; exportId: string; revisionId: string; leaseId: string; expiresAt: string
}

export type BrowserLayerClaim = BrowserLayerStatus | (BrowserLayerLease & {
  document: Composition; images: Record<string, string>
})

export interface BrowserLayerUploadInput {
  leaseId: string
  bytes: number
  sha256: string
  multipart?: boolean
}

export interface BrowserLayerUploadPlan {
  exportId: string
  uploadUrl: string | null
  multipart?: { partBytes: number; uploaded: number[] }
}
