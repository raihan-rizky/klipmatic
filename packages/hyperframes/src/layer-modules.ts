import { createComposition, makeLayer, parseComposition, type Composition, type Layer, type LayerGroup, type Presentation, type VisualLayerKind } from './layers'
import type { OutputSettings } from './contracts'

const hyperframes = 'https://hyperframes.heygen.com/guides/motion-graphics'
const lemo = 'https://github.com/lemomo-ai/lemo-opuscar'

interface LayerModule {
  id: string
  name: string
  description: string
  type: 'layer' | 'layout'
  duration: number
  source?: string
}

export const LAYER_MODULE_VERSION = 1
export const LAYER_MODULES: readonly LayerModule[] = [
  { id: 'background', name: 'Solid Background', description: 'An editable full-frame color.', type: 'layer', duration: Infinity },
  { id: 'text', name: 'Text', description: 'A title with editable copy and type.', type: 'layer', duration: Infinity },
  { id: 'shape', name: 'Accent Shape', description: 'A colored shape with editable position and size.', type: 'layer', duration: Infinity },
  { id: 'image', name: 'Image Frame', description: 'An image slot with editable crop and position.', type: 'layer', duration: Infinity },
  { id: 'effect', name: 'Film Grain', description: 'An adjustable full-frame grain effect.', type: 'layer', duration: Infinity, source: hyperframes },
  { id: 'kinetic-title', name: 'Kinetic Title', description: 'An opening headline with a short entrance.', type: 'layout', duration: 4, source: hyperframes },
  { id: 'lower-third', name: 'Lower Third', description: 'A label and supporting line over the scene.', type: 'layout', duration: 5, source: hyperframes },
  { id: 'diagram-callout', name: 'Diagram Callout', description: 'A short explanation with a highlighted marker.', type: 'layout', duration: 5, source: lemo },
  { id: 'comparison', name: 'Two-Panel Comparison', description: 'Two labeled panels that compare contrasting ideas.', type: 'layout', duration: 7, source: 'https://github.com/heygen-com/hyperframes/blob/main/docs/catalog/components/comparison-split.mdx' },
  { id: 'statistic', name: 'Statistic Card', description: 'One featured value with a supporting label.', type: 'layout', duration: 5, source: hyperframes },
  { id: 'takeaway', name: 'Takeaway Card', description: 'A closing statement with supporting copy.', type: 'layout', duration: 5, source: lemo },
]

export interface LayerModuleOptions {
  assetId?: string
  palette?: { ink: string; surface: string; accent: string; font: string }
}

const defaultPalette = { ink: '#fff4df', surface: '#222724', accent: '#daff69', font: 'Inter' }

export function insertLayerModule(scene: Composition, moduleId: string, instance: string, frame: number,
  presentation: Presentation, options: LayerModuleOptions = {}): Composition {
  const module = LAYER_MODULES.find(item => item.id === moduleId)
  if (!module) throw new Error('This starter is unavailable.')
  const total = scene.output.duration * scene.output.fps
  const start = Math.max(0, Math.min(total - 1, Math.round(frame)))
  const end = Math.min(total, start + module.duration * scene.output.fps)
  const groupId = module.type === 'layout' ? instance + '-style' : null
  const palette = options.palette ?? defaultPalette
  const { ink, surface, accent, font } = palette
  const portrait = scene.output.height > scene.output.width
  const layer = <K extends VisualLayerKind>(kind: K, slot: string) => ({
    ...makeLayer(kind, instance + '-' + slot, start, end), groupId,
  })
  const text = (slot: string, name: string, copy: string, x: number, y: number, width: number, size: number, color = ink): Layer =>
    ({ ...layer('text', slot), name, text: copy, x, y, width, height: Math.max(.10, size * 2.4), size, color, font })
  const shape = (slot: string, name: string, x: number, y: number, width: number, height: number, color = surface): Extract<Layer, { kind: 'shape' }> =>
    ({ ...layer('shape', slot), name, x, y, width, height, color })
  const motion = (target: string): Layer => ({
    ...layer('effect', 'entrance'), name: 'Title entrance', effect: 'rise', end: Math.min(end, start + 28),
    targetId: instance + '-' + target, intensity: .8,
  })
  const group: LayerGroup[] = groupId ? [{ id: groupId, name: module.name, styleId: module.id,
    presentation, start, end, x: 0, y: 0, scale: 1, opacity: 1, hidden: false }] : []
  let layers: Layer[]
  switch (module.id) {
    case 'background': layers = [{ ...layer('background', 'background'), color: surface }]; break
    case 'text': layers = [text('title', 'Text', 'Write a title', .1, .38, .8, .075)]; break
    case 'shape': layers = [{ ...layer('shape', 'shape'), color: accent }]; break
    case 'image': layers = [{ ...layer('image', 'image'), assetId: options.assetId ?? null }]; break
    case 'effect': layers = [layer('effect', 'grain')]; break
    case 'kinetic-title': layers = [
      shape('line', 'Accent line', .1, .34, .13, .012, accent),
      text('title', 'Opening title', 'Your opening title', .1, .39, .8, portrait ? .09 : .075),
      motion('title'),
    ]; break
    case 'lower-third': layers = [
      shape('plate', 'Lower third plate', .08, .71, .84, .18),
      shape('accent', 'Accent', .08, .71, .012, .18, accent),
      text('title', 'Label', 'Name or topic', .12, .735, .75, .042),
      text('detail', 'Detail', 'Add context', .12, .80, .75, .029),
    ]; break
    case 'diagram-callout': layers = [
      { ...shape('marker', 'Diagram marker', .09, .43, .045, portrait ? .025 : .08, accent), kind: 'shape', shape: 'ellipse' },
      shape('plate', 'Callout plate', .17, .38, .73, .21),
      text('detail', 'Callout', 'Explain a detail', .21, .43, .64, .046),
    ]; break
    case 'comparison': layers = [
      shape('left', 'First panel', .08, .32, .40, .33),
      shape('right', 'Second panel', .52, .32, .40, .33),
      shape('rule', 'Divider', .495, .32, .01, .33, accent),
      text('first', 'First label', 'First idea', .11, .46, .34, .039),
      text('second', 'Second label', 'Second idea', .55, .46, .34, .039),
    ]; break
    case 'statistic': layers = [
      shape('plate', 'Statistic plate', .09, .29, .82, .4),
      text('value', 'Statistic', '42%', .15, .34, .7, .12, accent),
      text('detail', 'Explanation', 'Give the number context', .15, .56, .7, .036),
    ]; break
    case 'takeaway': layers = [
      shape('line', 'Accent line', .1, .30, .16, .012, accent),
      text('title', 'Takeaway', 'The takeaway', .1, .36, .8, .074),
      text('detail', 'Supporting line', 'One thing to remember', .1, .57, .8, .04),
    ]; break
    default: throw new Error('This starter is unavailable.')
  }
  return parseComposition({ ...scene, groups: [...scene.groups, ...group],
    layers: module.id === 'background' ? [...layers, ...scene.layers] : [...scene.layers, ...layers] })
}

export function compileModuleCatalog(output: OutputSettings, presentation: Presentation, options?: LayerModuleOptions) {
  const empty = createComposition(output)
  return { version: LAYER_MODULE_VERSION, entries: LAYER_MODULES.filter(item => item.type === 'layout').map(item => {
    const template = insertLayerModule(empty, item.id, 'template', 0, presentation, options)
    return { id: item.id, description: item.description, layers: template.layers, group: template.groups[0]! }
  }) }
}
