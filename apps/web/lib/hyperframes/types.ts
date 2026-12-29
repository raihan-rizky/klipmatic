import { DEFAULT_OUTPUT, type OutputSettings } from '../../../../packages/hyperframes/src/contracts'
import type { MotionStyleId } from '../../../../packages/hyperframes/src/motion-styles'
import type { WorkerAvailabilitySnapshot } from '../workerJobs'

export const GENERATION_QUALITIES = ['low', 'medium', 'high', 'max'] as const
export type GenerationQuality = typeof GENERATION_QUALITIES[number]

export interface HyperframeDraft {
  prompt: string
  starterId: string | null
  output: OutputSettings
  assetIds: string[]
  baseRevisionId: string | null
  layerStyleId?: string | null
  layerPresentation?: 'separate' | 'grouped'
  refinePrompts?: boolean
  soundEffects?: boolean
  generationMode?: 'modules'
  generationQuality?: GenerationQuality
  motionStyleId?: MotionStyleId
  styleProfileId?: string
}

export const DEFAULT_DRAFT: HyperframeDraft = { prompt: '', starterId: null, output: DEFAULT_OUTPUT, assetIds: [], baseRevisionId: null, generationQuality: 'medium' }

export function referenceStyleId(draft: HyperframeDraft) {
  const id = draft.styleProfileId ?? draft.motionStyleId
  return !draft.generationMode && !draft.layerStyleId && id && id !== 'auto' ? id : null
}

export interface HyperframeRevisionDto {
  id: string
  number: number
  input: HyperframeDraft
  starterVersion: string | null
  personalVideo?: {provider:string;model:string}
  sourceStatus: 'pending' | 'generating' | 'validating' | 'ready' | 'failed'
  renderStatus: 'pending' | 'rendering' | 'ready' | 'failed'
  posterUrl: string | null
  videoUrl: string | null
  downloadUrl: string | null
  clipId: string | null
  clipKind: 'candidate' | 'generated' | null
  error: { code: string; message: string } | null
  createdAt: string
  layered?: boolean
  workerProgress?: { timedOut: boolean; availability: WorkerAvailabilitySnapshot }
}

export interface HyperframeProjectDto {
  id: string
  title: string
  draft: HyperframeDraft
  draftVersion: number
  activeRevisionId: string | null
  selectedRevisionId: string | null
  revisions: HyperframeRevisionDto[]
}

export interface SubmitHyperframeInput {
  fundingId?: string
  draft: HyperframeDraft
  expectedVersion: number
  requestKey: string
}

export interface SubmittedRevision { revisionId: string; jobId: string; layered?: boolean }
