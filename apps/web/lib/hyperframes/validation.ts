import { validateOutput } from '../../../../packages/hyperframes/src/bundle'
import { getStarter } from '../../../../packages/hyperframes/src/catalogue'
import { findLayerStyle } from '../../../../packages/hyperframes/src/layer-styles'
import { findMotionStyle } from '../../../../packages/hyperframes/src/motion-styles'
import { findLunaProfile } from '../../../../packages/hyperframes/src/luna-profiles'
import { HyperframeError, UUID } from './errors'
import { GENERATION_QUALITIES, type GenerationQuality, type HyperframeDraft } from './types'

export function validateDraft(input: unknown, submitting = false): HyperframeDraft {
  if (!input || typeof input !== 'object') throw new HyperframeError('INVALID_DRAFT', 'Enter a prompt and choose output settings.')
  const draft = input as Record<string, unknown>
  if (typeof draft.prompt !== 'string' || draft.prompt.length > 4000 || (submitting && !draft.prompt.trim())) throw new HyperframeError('INVALID_PROMPT', 'Use a prompt between 1 and 4,000 characters.')
  if (!Array.isArray(draft.assetIds) || draft.assetIds.length > 5 || draft.assetIds.some(id => typeof id !== 'string' || !UUID.test(id)) || new Set(draft.assetIds).size !== draft.assetIds.length) throw new HyperframeError('INVALID_INPUTS', 'Choose up to five different images.')
  if (draft.baseRevisionId !== null && (typeof draft.baseRevisionId !== 'string' || !UUID.test(draft.baseRevisionId))) throw new HyperframeError('INVALID_DRAFT', 'Choose a saved base revision.')
  if (draft.starterId !== null && typeof draft.starterId !== 'string') throw new HyperframeError('INVALID_STYLE', 'Choose a style starter or Auto from prompt.')
  let output
  try { getStarter(draft.starterId as string | null); output = validateOutput(draft.output) }
  catch { throw new HyperframeError('INVALID_DRAFT', 'Choose a valid style, aspect ratio, and duration.') }
  if (draft.layerStyleId != null && (typeof draft.layerStyleId !== 'string' || !findLayerStyle(draft.layerStyleId))) throw new HyperframeError('INVALID_STYLE', 'Gaya lapisan tidak tersedia.')
  if (draft.layerPresentation != null && draft.layerPresentation !== 'separate' && draft.layerPresentation !== 'grouped') throw new HyperframeError('INVALID_STYLE', 'Pilih tata letak lapisan.')
  if (draft.generationMode !== undefined && draft.generationMode !== 'modules') throw new HyperframeError('INVALID_DRAFT', 'Choose a supported generation mode.')
  if (draft.generationQuality !== undefined && !GENERATION_QUALITIES.includes(draft.generationQuality as GenerationQuality)) {
    throw new HyperframeError('INVALID_DRAFT', 'Choose Low, Medium, High or Max.')
  }
  if (draft.refinePrompts !== undefined && typeof draft.refinePrompts !== 'boolean') throw new HyperframeError('INVALID_DRAFT', 'Choose whether to refine prompts.')
  if (draft.soundEffects !== undefined && typeof draft.soundEffects !== 'boolean') throw new HyperframeError('INVALID_DRAFT', 'Choose whether to add sound effects.')
  const profile = findLunaProfile(draft.styleProfileId)
  if (draft.styleProfileId !== undefined && (!profile?.sourceId || draft.motionStyleId || draft.starterId || draft.layerStyleId || draft.generationMode)) {
    throw new HyperframeError('INVALID_STYLE', 'Pilih satu profil gerak 2D yang tersedia.')
  }
  const motionStyle = findMotionStyle(draft.motionStyleId)
  if (draft.motionStyleId !== undefined && (!motionStyle || draft.starterId || draft.layerStyleId || draft.generationMode)) {
    throw new HyperframeError('INVALID_STYLE', 'Pilih satu gaya gerak atau satu style starter.')
  }
  return {
    prompt: draft.prompt, starterId: draft.starterId as string | null, output, assetIds: draft.assetIds as string[], baseRevisionId: draft.baseRevisionId as string | null,
    ...(draft.layerStyleId !== undefined ? { layerStyleId: draft.layerStyleId as string | null } : {}),
    ...(draft.layerPresentation ? { layerPresentation: draft.layerPresentation as 'separate' | 'grouped' } : {}),
    ...(draft.generationQuality !== undefined ? { generationQuality: draft.generationQuality as GenerationQuality } : {}),
    ...(draft.generationMode === 'modules' ? { generationMode: 'modules' as const } : {}),
    ...(motionStyle ? { motionStyleId: motionStyle.id } : {}),
    ...(profile?.sourceId ? { styleProfileId: profile.id } : {}),
    ...(typeof draft.refinePrompts === 'boolean' ? { refinePrompts: draft.refinePrompts } : {}),
    ...(typeof draft.soundEffects === 'boolean' ? { soundEffects: draft.soundEffects } : {}),
  }
}

export function requireVersion(value: unknown): asserts value is number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new HyperframeError('INVALID_REQUEST', 'A draft version is required.')
}
