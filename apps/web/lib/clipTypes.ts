import type { ClipStylePresetId, EditSpecV3, TranscriptWord } from '@klipmatic/engine'
import type { MediaAssetDto } from './mediaAssets'

export type ResolvedMediaAsset = MediaAssetDto & { scene?: import('@klipmatic/engine').ScenePlacement & { images: Record<string, string> } }

export interface ClipEditRevision {
  editSpec: EditSpecV3
  editVersion: number
}

export interface ClipPreviewStatus {
  clipId: string
  status: 'pending' | 'rendering' | 'ready' | 'failed'
  url: string | null
  jobId: string | null
  errorCode: string | null
  /** True ketika preview sudah di-render sebagai klip 9:16 oleh worker. */
  prerendered: boolean
}

export interface ClipAnalysis {
  startSec: number
  endSec: number
  score: number
  hook: string
  reason: string | null
}

export interface ClipEditorPayload {
  manualEditing?: boolean
  clip: ClipEditRevision & {
    id: string
    projectId: string
    candidateId: string | null
    originRevisionId?: string
    layeredOrigin?: boolean
    title: string
    durationSec: number
    renderStatus: 'draft' | 'rendering' | 'done' | 'failed'
    styleSuggestion?: { presetId: ClipStylePresetId; hook: string }
    timingPrecision: 'word' | 'estimated'
  }
  analysis?: ClipAnalysis
  words: TranscriptWord[]
  reframeSuggestion?: NonNullable<EditSpecV3['reframe']>
  trackingPending?: boolean
  segment: {
    status: 'pending' | 'ready' | 'failed'
    isFixture?: boolean
    url: string | null
    jobId: string | null
    errorCode: string | null
  }
  assets: ResolvedMediaAsset[]
  generatedRevisions?: Array<{ revisionId: string; number: number; assetId: string; exportId?: string; name?: string }>
}
