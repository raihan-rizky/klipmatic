import type { EditSpecV3, TimelineCommand, VisualTransform } from '@klipmatic/engine'
import { createComposition, makeLayer, type Presentation, type VisualLayerKind } from '../../../packages/hyperframes/src/layers'
import { makeGraphicAccent, type GraphicAccent } from '../../../packages/hyperframes/src/graphic-accents'
import { insertLayerModule, LAYER_MODULES } from '../../../packages/hyperframes/src/layer-modules'
import { findLayerStyle, insertLayerStyle } from '../../../packages/hyperframes/src/layer-styles'

export const CLIP_LAYER_SOURCE = 'clip-layer'
export const CLIP_LAYER_TRACK_PREFIX = 'layer:'

export type ClipLayerChoice =
  | { kind: 'visual'; layer: Exclude<VisualLayerKind, 'image'>; graphic?: GraphicAccent }
  | { kind: 'style'; id: string; presentation: Presentation }
  | { kind: 'media'; id: string; name: string; transform?: VisualTransform }

export type ClipLayerCommand = Extract<TimelineCommand, { type: 'insertAsset' | 'insertScenePlacement' }>

export function createClipLayerCommand(spec: EditSpecV3, playhead: number, choice: ClipLayerChoice, id: string): ClipLayerCommand {
  const { frameRate: fps, width, height } = spec.output
  const remainingFrames = Math.floor((spec.timeline.duration - playhead) * fps + 1e-7)
  if (remainingFrames < 1) throw new Error('Place the playhead before the end to add a layer.')
  if (spec.timeline.tracks.length >= 50) throw new Error('This timeline has reached its track limit.')

  const occurrence = { trackId: CLIP_LAYER_TRACK_PREFIX + id, clipId: 'clip:' + id, timelineStart: playhead }
  if (choice.kind === 'media') {
    return { type: 'insertAsset', ...occurrence, trackName: choice.name, assetId: choice.id, initialTransform: choice.transform }
  }

  let document = createComposition({ width, height, fps, duration: 10 })
  const frames = document.output.duration * fps
  let trackName: string
  if (choice.kind === 'visual') {
    const layer = choice.graphic
      ? makeGraphicAccent(choice.graphic, id, 0, frames, document.output, '#daff69')
      : makeLayer(choice.layer, id, 0, frames)
    document.layers = [layer]
    trackName = layer.name
  } else {
    const style = findLayerStyle(choice.id)
    const module = LAYER_MODULES.find(item => item.id === choice.id)
    if (!style && !module) throw new Error('This layer style is unavailable.')
    if (style) {
      const title = style.effect && style.effect !== 'grain' ? makeLayer('text', id + '-title', 0, frames) : null
      if (title) document.layers = [title]
      document = insertLayerStyle(document, style.id, id, 0, choice.presentation, title?.id)
      if (style.id === 'caption-news') document.layers = document.layers.filter(layer => layer.kind !== 'background' && layer.kind !== 'image')
      trackName = style.name
    } else {
      document = insertLayerModule(document, choice.id, id, 0, choice.presentation)
      trackName = module!.name
    }
  }

  return {
    type: 'insertScenePlacement',
    ...occurrence,
    trackName,
    placementId: 'scene:' + id,
    placement: { sourceId: CLIP_LAYER_SOURCE, document },
    initialTransform: { x: 0, y: 0, width: 1, height: 1 },
    inFrame: 0,
    outFrame: Math.min(5 * fps, remainingFrames, Math.max(...document.layers.map(layer => layer.end))),
  }
}
