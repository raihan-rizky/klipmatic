import { CLIP_VIDEO_LOOKS, type ClipVideoLookId, type EditSpecV3, type TimelineCommand, type VisualTransform } from '@klipmatic/engine'
import { createComposition, makeLayer, parseComposition, type Composition, type Layer, type Presentation, type VisualLayerKind } from '../../../packages/hyperframes/src/layers'
import { makeGraphicAccent, type GraphicAccent } from '../../../packages/hyperframes/src/graphic-accents'
import { insertLayerModule, LAYER_MODULES } from '../../../packages/hyperframes/src/layer-modules'
import { findLayerStyle, insertLayerStyle } from '../../../packages/hyperframes/src/layer-styles'

export const CLIP_LAYER_SOURCE = 'clip-layer'
export const CLIP_LAYER_TRACK_PREFIX = 'layer:'
export const CLIP_PROMPT_LAYER_KINDS = ['text', 'shape', 'background'] as const
export type ClipPromptLayerKind = typeof CLIP_PROMPT_LAYER_KINDS[number]
export type ClipLayerPromptReceipt = { projectId: string; revisionId: string; layerId: string }

export type ClipLayerChoice =
  | { kind: 'visual'; layer: Exclude<VisualLayerKind, 'image'>; graphic?: GraphicAccent }
  | { kind: 'style'; id: string; presentation: Presentation }
  | { kind: 'look-graphic'; lookId: ClipVideoLookId; text: string }
  | { kind: 'media'; id: string; name: string; transform?: VisualTransform }
  | { kind: 'generated'; document: Composition; layerId: string }

export type ClipLayerCommand = Extract<TimelineCommand, { type: 'insertAsset' | 'insertScenePlacement' }>

const lookCards: Record<ClipVideoLookId, { template: string; headline: string; colors: Record<string, string> }> = {
  'studio-stack': { template: 'quote-callout', headline: 'quote', colors: { card: '#251937', rule: '#B184EE', quote: '#FBF5FF' } },
  'neon-cut': { template: 'swiss-motion', headline: 'title', colors: { back: '#171125', grid: '#715B8D', dot: '#FA78BE', title: '#FFEDF6' } },
  'film-strip': { template: 'clean-bar', headline: 'name', colors: { card: '#48382C', tab: '#D7A669', name: '#F9EACF' } },
}

function personalizeCard(document: Composition, id: string, look: ClipVideoLookId, title: string, name: string): Composition {
  const { headline, colors } = lookCards[look]
  const portrait = document.output.height > document.output.width
  const label = portrait ? { x: .087, y: .907, width: .826, height: .072 } : { x: .083, y: .755, width: .56, height: .117 }
  const insetY = portrait ? .009 : .015
  const filmLabel: Record<string, Pick<Layer, 'x' | 'y' | 'width' | 'height'>> = look === 'film-strip' ? {
    card: label,
    tab: { ...label, width: portrait ? .012 : .006 },
    name: { x: label.x + .025, y: label.y + insetY, width: label.width - .05, height: label.height - 2 * insetY },
  } : {}
  const layers = document.layers.flatMap<Layer>(layer => {
    const slot = layer.id.slice(id.length + 1)
    const color = colors[slot]
    if (layer.kind === 'text') {
      if (slot !== headline) return []
      return [{ ...layer, ...filmLabel[slot], name: 'Teks kartu', text: title.trim().slice(0, 1200), color: color ?? layer.color,
        font: look === 'film-strip' ? 'Playfair Display' : layer.font,
        textFit: { minSize: .015, maxReadingUnits: 1200, verbatim: true, verticalAlign: 'center' } }]
    }
    return [color && (layer.kind === 'shape' || layer.kind === 'background') ? { ...layer, ...filmLabel[slot], color } : layer]
  })
  return { ...document, layers, groups: document.groups.map(group => ({ ...group, name })) }
}

export function createClipLayerCommand(spec: EditSpecV3, playhead: number, choice: ClipLayerChoice, id: string): ClipLayerCommand {
  const { frameRate: fps, width, height } = spec.output
  const remainingFrames = Math.floor((spec.timeline.duration - playhead) * fps + 1e-7)
  if (remainingFrames < 1) throw new Error('Place the playhead before the end to add a layer.')
  if (spec.timeline.tracks.length >= 50) throw new Error('This timeline has reached its track limit.')

  const occurrence = { trackId: CLIP_LAYER_TRACK_PREFIX + id, clipId: 'clip:' + id, timelineStart: playhead }
  if (choice.kind === 'media') {
    return { type: 'insertAsset', ...occurrence, trackName: choice.name, assetId: choice.id, initialTransform: choice.transform }
  }

  if (choice.kind === 'generated') {
    const document = parseComposition(choice.document)
    const layer = document.layers.find(item => item.id === choice.layerId)
    if (!layer || !CLIP_PROMPT_LAYER_KINDS.some(kind => kind === layer.kind) ||
        layer.hidden || layer.opacity === 0 || (layer.kind === 'text' && !layer.text.trim())) {
      throw new Error('Hasil prompt tidak berisi layer yang bisa ditampilkan.')
    }
    return {
      type: 'insertScenePlacement',
      ...occurrence,
      trackName: layer.name,
      behindVideo: layer.kind === 'background',
      placementId: 'scene:' + id,
      placement: { sourceId: CLIP_LAYER_SOURCE, document: { ...document, groups: [], layers: [{ ...layer, groupId: null }] } },
      initialTransform: { x: 0, y: 0, width: 1, height: 1 },
      inFrame: layer.start,
      outFrame: Math.min(layer.end, layer.start + Math.max(1, Math.floor(remainingFrames * document.output.fps / fps))),
    }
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
    const styleId = choice.kind === 'look-graphic' ? lookCards[choice.lookId].template : choice.id
    const style = findLayerStyle(styleId)
    const module = choice.kind === 'style' ? LAYER_MODULES.find(item => item.id === styleId) : undefined
    if (!style && !module) throw new Error('This layer style is unavailable.')
    if (style) {
      const title = style.effect && style.effect !== 'grain' ? makeLayer('text', id + '-title', 0, frames) : null
      if (title) document.layers = [title]
      document = insertLayerStyle(document, style.id, id, 0, choice.kind === 'look-graphic' ? 'grouped' : choice.presentation, title?.id)
      if (style.id === 'caption-news') document.layers = document.layers.filter(layer => layer.kind !== 'background' && layer.kind !== 'image')
      trackName = style.name
    } else {
      document = insertLayerModule(document, styleId, id, 0, choice.kind === 'style' ? choice.presentation : 'grouped')
      trackName = module!.name
    }
    if (choice.kind === 'look-graphic') {
      const look = CLIP_VIDEO_LOOKS.find(item => item.id === choice.lookId)!
      trackName = look.graphic + ' · ' + look.label
      document = personalizeCard(document, id, choice.lookId, choice.text, trackName)
    }
  }

  return {
    type: 'insertScenePlacement',
    ...occurrence,
    trackName,
    behindVideo: choice.kind === 'visual' && choice.layer === 'background',
    placementId: 'scene:' + id,
    placement: { sourceId: CLIP_LAYER_SOURCE, document },
    initialTransform: { x: 0, y: 0, width: 1, height: 1 },
    inFrame: 0,
    outFrame: Math.min(5 * fps, remainingFrames, Math.max(...document.layers.map(layer => layer.end))),
  }
}
