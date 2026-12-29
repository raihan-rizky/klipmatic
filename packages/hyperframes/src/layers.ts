import fonts from '../assets/fonts.json'
import { validateOutput } from './bundle'
import type { OutputSettings } from './contracts'
import { parseFigure, parseModel, parsePainting, type FlatFigure, type ArtModel, type PaintedPiece } from './reference-art/data'
import { getSoundEffect } from './sound-catalog'
import { CAMERA_MOVES, type SceneCamera } from './scene-camera'
import { LAYER_EASINGS, LINK_STYLES, parseDrawing, parseTransformKeys, type ArtLink, type LayerEasing,
  type TransformKey, type VectorPath } from './layer-art'
import { parseActionScene, type ActionScene } from './action-scene/data'
import { parseMotionPart, parseMotionShots, type MotionPart, type MotionShot } from './action-scene/motion-data'
import { MAX_SCENE_TRANSITION_FRAMES, MIN_SCENE_TRANSITION_FRAMES, SCENE_TRANSITION_STYLES, sceneTransitionKey,
  type SceneTransition, type SceneTransitionChange } from './scene-transitions'

export const ADDABLE_LAYER_KINDS = ['background', 'shape', 'image', 'text', 'effect'] as const
export const LAYER_KINDS = [...ADDABLE_LAYER_KINDS, 'action', 'motion', 'sound'] as const
export const EFFECTS = ['rise', 'focus', 'grain', 'snap', 'wipe', 'bounce', 'heartbeat', 'glow', 'particles'] as const
export const SHAPES = ['rectangle', 'ellipse', 'triangle', 'grid', 'shade'] as const
export const SUBTITLE_ANIMATIONS = ['none', 'fade-up', 'word-reveal', 'line-wipe'] as const
export const LAYER_FONTS = [...new Set(fonts.map(font => font.family))]
export const MAX_LAYERS = 48
export const MAX_SOUND_LAYERS = 12
export const MAX_COMPOSITION_LAYERS = MAX_LAYERS + MAX_SOUND_LAYERS
export type LayerKind = typeof LAYER_KINDS[number]
export type VisualLayerKind = Exclude<LayerKind, 'sound'>
export type LayerEffect = typeof EFFECTS[number]
export type Presentation = 'separate' | 'grouped'

interface Timing { start: number; end: number }

export interface LayerBase extends Timing {
  id: string
  name: string
  x: number
  y: number
  width: number
  height: number
  opacity: number
  hidden: boolean
  groupId: string | null
  keyframes?: TransformKey[]
  easing?: LayerEasing
}

export interface GeneratedTextFit {
  preserveWhole?: boolean
  minSize: number
  maxReadingUnits: number
  alternate?: string
  verbatim?: boolean
  backingColor?: string
  verticalAlign?: 'center' | 'bottom'
}

export interface TextLayer extends LayerBase {
  kind: 'text'
  text: string
  font: string
  weight: number
  size: number
  color: string
  align: 'left' | 'center' | 'right'
  textFit?: GeneratedTextFit | null
  subtitleAnimation?: typeof SUBTITLE_ANIMATIONS[number] | null
}

export type MotionLayer = LayerBase & { kind: 'motion'; part: MotionPart }
export type ShapeLayer = LayerBase & {
  kind: 'shape'; shape: typeof SHAPES[number]; color: string; drawing?: VectorPath[]; link?: ArtLink
  figure?: FlatFigure; model?: ArtModel; painting?: PaintedPiece[]
}

export interface SoundLayer extends LayerBase {
  kind: 'sound'
  soundId: string
  sourceOffset: number
  volume: number
}

export type Layer =
  | TextLayer
  | SoundLayer
  | (LayerBase & { kind: 'action'; visual: ActionScene })
  | MotionLayer
  | (LayerBase & { kind: 'image'; assetId: string | null; fit: 'cover' | 'contain' })
  | ShapeLayer
  | (LayerBase & { kind: 'background'; color: string })
  | (LayerBase & { kind: 'effect'; effect: LayerEffect; targetId: string | null; intensity: number })

export type VisualLayer = Exclude<Layer, SoundLayer>

export interface LayerGroup extends Timing {
  id: string
  scene?: true
  name: string
  styleId: string
  presentation: Presentation
  x: number
  y: number
  scale: number
  opacity: number
  hidden: boolean
  motionShots?: MotionShot[]
  camera?: SceneCamera
}

export interface Composition {
  version: 1
  output: OutputSettings
  layers: Layer[]
  groups: LayerGroup[]
  sceneTransitions?: SceneTransition[]
}

export interface PendingLayer extends Timing {
  id: string
  name: string
  kind: VisualLayerKind
  status: 'pending' | 'failed'
  groupId?: string | null
  before?: string[]
  draft?: VisualLayer
}

export const FRAME_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/
const OBJECT_ID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i

function object(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Lapisan tidak valid.')
  return input as Record<string, unknown>
}

function number(input: unknown, min: number, max: number, whole = false): number {
  if (typeof input !== 'number' || !Number.isFinite(input) || input < min || input > max || (whole && !Number.isInteger(input))) {
    throw new Error('Nilai lapisan di luar rentang.')
  }
  return input
}

function option<T extends string>(input: unknown, values: readonly T[]): T {
  if (typeof input !== 'string' || !values.includes(input as T)) throw new Error('Pilihan lapisan tidak tersedia.')
  return input as T
}

function id(input: unknown): string {
  if (typeof input !== 'string' || !FRAME_ID.test(input)) throw new Error('ID lapisan tidak valid.')
  return input
}

function text(input: unknown, max: number, empty = false): string {
  if (typeof input !== 'string' || input.length > max || (!empty && !input.trim())) throw new Error('Teks lapisan tidak valid.')
  return input
}

function flag(input: unknown): boolean {
  if (typeof input !== 'boolean') throw new Error('Visibilitas lapisan tidak valid.')
  return input
}

function color(input: unknown): string {
  if (typeof input !== 'string' || !/^#[a-f0-9]{6}$/i.test(input)) throw new Error('Gunakan warna heksadesimal.')
  return input.toLowerCase()
}

function parseTextFit(input: unknown): GeneratedTextFit | null {
  if (input === null) return null
  const fit = object(input)
  return {
    minSize: number(fit.minSize, .008, .45),
    maxReadingUnits: number(fit.maxReadingUnits, 1, 1200, true),
    ...(fit.alternate === undefined ? {} : { alternate: text(fit.alternate, 1200) }),
    ...(fit.verbatim === undefined ? {} : { verbatim: flag(fit.verbatim) }),
    ...(fit.preserveWhole === undefined ? {} : { preserveWhole: flag(fit.preserveWhole) }),
    ...(fit.backingColor === undefined ? {} : { backingColor: color(fit.backingColor) }),
    ...(fit.verticalAlign === undefined ? {} : { verticalAlign: option(fit.verticalAlign, ['center', 'bottom'] as const) }),
  }
}

function timing(input: Record<string, unknown>, frames: number): Timing {
  const start = number(input.start, 0, frames - 1, true)
  return { start, end: number(input.end, start + 1, frames, true) }
}

export function parseLayer(input: unknown, frames: number): Layer {
  const value = object(input)
  const kind = option(value.kind, LAYER_KINDS)
  const base: LayerBase = {
    id: id(value.id), name: text(value.name, 80), ...timing(value, frames),
    ...(kind === 'sound' ? { x: 0, y: 0, width: 1, height: 1, opacity: 1 } : {
      x: number(value.x, -2, 2), y: number(value.y, -2, 2),
      width: number(value.width, .005, 2), height: number(value.height, .005, 2),
      opacity: number(value.opacity, 0, 1),
    }),
    hidden: flag(value.hidden), groupId: value.groupId == null ? null : id(value.groupId),
    ...((kind === 'shape' || kind === 'image' || kind === 'text') && value.keyframes !== undefined ? {
      keyframes: parseTransformKeys(value.keyframes), easing: option(value.easing ?? 'smooth', LAYER_EASINGS),
    } : {}),
  }
  switch (kind) {
    case 'sound': {
      const soundId = text(value.soundId, 128)
      if (!getSoundEffect(soundId)) throw new Error('Choose a bundled sound effect.')
      return { ...base, kind, soundId, sourceOffset: number(value.sourceOffset, 0, frames, true), volume: number(value.volume, 0, 1) }
    }
    case 'text':
      return {
        ...base, kind, text: text(value.text, 1200, true), font: option(value.font, LAYER_FONTS),
        weight: number(value.weight, 100, 900, true), size: number(value.size, .008, .45),
        color: color(value.color), align: option(value.align, ['left', 'center', 'right']),
        ...(value.textFit === undefined ? {} : { textFit: parseTextFit(value.textFit) }),
        ...(value.subtitleAnimation === undefined ? {} : {
          subtitleAnimation: value.subtitleAnimation === null ? null : option(value.subtitleAnimation, SUBTITLE_ANIMATIONS),
        }),
      }
    case 'image': {
      const assetId = value.assetId == null ? null : text(value.assetId, 36)
      if (assetId !== null && !OBJECT_ID.test(assetId)) throw new Error('Aset gambar tidak valid.')
      return { ...base, kind, assetId, fit: option(value.fit, ['cover', 'contain']) }
    }
    case 'action':
      return { ...base, kind, visual: parseActionScene(value.visual) }
    case 'motion':
      return { ...base, kind, part: parseMotionPart(value.part) }
    case 'shape': {
      const shape = { ...base, kind, color: color(value.color), shape: option(value.shape, SHAPES) }
      if ([value.drawing, value.link, value.figure, value.model, value.painting].filter(field => field !== undefined).length > 1) {
        throw new Error('Choose one source of shape geometry.')
      }
      if (value.figure !== undefined) return { ...shape, figure: parseFigure(value.figure) }
      if (value.model !== undefined) return { ...shape, model: parseModel(value.model) }
      if (value.painting !== undefined) return { ...shape, painting: parsePainting(value.painting) }
      if (value.link !== undefined) {
        const link = object(value.link)
        const from = id(link.from), to = id(link.to)
        if (from === to || from === base.id || to === base.id || value.drawing !== undefined) throw new Error('Invalid vector link.')
        return { ...shape, link: { from, to, style: option(link.style, LINK_STYLES) } }
      }
      return value.drawing === undefined ? shape : { ...shape, drawing: parseDrawing(value.drawing) }
    }
    case 'background':
      return { ...base, kind, color: color(value.color) }
    case 'effect':
      return {
        ...base, kind, effect: option(value.effect, EFFECTS),
        targetId: value.targetId == null ? null : id(value.targetId), intensity: number(value.intensity, 0, 1),
      }
  }
}

export function parseLayerGroup(input: unknown, frames: number): LayerGroup {
  const value = object(input)
  const camera = value.camera === undefined ? undefined : object(value.camera)
  return {
    id: id(value.id), name: text(value.name, 80), styleId: id(value.styleId),
    ...(value.scene === true ? { scene: true as const } : {}),
    ...(camera && { camera: { move: option(camera.move, CAMERA_MOVES), amount: number(camera.amount, 0, .16) } }),
    ...(value.motionShots !== undefined ? { motionShots: parseMotionShots(value.motionShots) } : {}),
    presentation: option(value.presentation, ['separate', 'grouped']),
    ...timing(value, frames), x: number(value.x, -2, 2), y: number(value.y, -2, 2),
    scale: number(value.scale, .05, 4), opacity: number(value.opacity, 0, 1), hidden: flag(value.hidden),
  }
}

export function parseSceneTransition(input: unknown): SceneTransition {
  const value = object(input)
  const fromGroupId = id(value.fromGroupId), toGroupId = id(value.toGroupId)
  if (fromGroupId === toGroupId) throw new Error('A transition needs two different scenes.')
  return {
    fromGroupId, toGroupId, style: option(value.style, SCENE_TRANSITION_STYLES),
    durationFrames: number(value.durationFrames, MIN_SCENE_TRANSITION_FRAMES, MAX_SCENE_TRANSITION_FRAMES, true),
  }
}

export function parseComposition(input: unknown): Composition {
  const value = object(input)
  if (value.version !== 1 || !Array.isArray(value.layers) || value.layers.length > MAX_COMPOSITION_LAYERS ||
      !Array.isArray(value.groups) || value.groups.length > MAX_LAYERS) throw new Error('Komposisi tidak valid.')
  const output = validateOutput(value.output)
  const frames = output.duration * output.fps
  const groups = value.groups.map(group => parseLayerGroup(group, frames))
  const layers = value.layers.map(layer => parseLayer(layer, frames))
  const soundCount = layers.filter(layer => layer.kind === 'sound').length
  if (soundCount > MAX_SOUND_LAYERS || layers.length - soundCount > MAX_LAYERS) throw new Error('Komposisi ini sudah mencapai batas lapisan.')
  const groupIds = new Set(groups.map(group => group.id))
  const ids = new Set([...groupIds, ...layers.map(layer => layer.id)])
  if (groupIds.size !== groups.length || ids.size !== groups.length + layers.length ||
      layers.some(layer => layer.groupId && !groupIds.has(layer.groupId))) throw new Error('Susunan lapisan tidak valid.')
  const assets = new Set(layers.flatMap(layer => layer.kind === 'image' && layer.assetId ? [layer.assetId] : []))
  if (assets.size > 5) throw new Error('Gunakan hingga 5 gambar per komposisi.')
  if (value.sceneTransitions === undefined) return { version: 1, output, layers, groups }
  if (!Array.isArray(value.sceneTransitions) || value.sceneTransitions.length > MAX_LAYERS) throw new Error('Invalid scene transitions.')
  const sceneIds = new Set(groups.filter(group => group.scene).map(group => group.id))
  const sceneTransitions = value.sceneTransitions.map(parseSceneTransition)
  if (new Set(sceneTransitions.map(sceneTransitionKey)).size !== sceneTransitions.length ||
      sceneTransitions.some(cut => !sceneIds.has(cut.fromGroupId) || !sceneIds.has(cut.toGroupId))) {
    throw new Error('A transition refers to unavailable scenes.')
  }
  return { version: 1, output, layers, groups, sceneTransitions }
}

export function createComposition(output: OutputSettings): Composition {
  return { version: 1, output: validateOutput(output), layers: [], groups: [] }
}

export function mergeLayerOrder(layers: Iterable<Layer>, order: string[]): Layer[] {
  const originals = [...layers]
  const byId = new Map(originals.map(layer => [layer.id, layer]))
  const chosen = new Set(order.filter(id => byId.has(id)))
  const anchored = new Map<string, Layer[]>()
  let waiting: Layer[] = []
  for (const layer of originals) {
    if (chosen.has(layer.id)) {
      if (waiting.length) anchored.set(layer.id, waiting)
      waiting = []
    } else waiting.push(layer)
  }
  return [...[...chosen].flatMap(id => [...(anchored.get(id) ?? []), byId.get(id)!]), ...waiting]
}

export interface CompositionChanges {
  changes: Array<{ id: string; value: Layer | null; fields?: string[] }>
  groups?: LayerGroup[]
  groupChanges?: Array<{ id: string; value: LayerGroup | null }>
  order?: string[]
  transitionChanges?: SceneTransitionChange[]
}

export function changedLayerFields(before: Layer, after: Layer): string[] {
  const previous = new Map(Object.entries(before))
  const fields = new Set(Object.entries(after).flatMap(([field, value]) => {
    const prior = previous.get(field)
    if (field === 'textFit' || prior === value) return []
    if (typeof value === 'object' && JSON.stringify(prior) === JSON.stringify(value)) return []
    return [field]
  }))
  if (before.kind === 'text' && after.kind === 'text' && JSON.stringify(before.textFit ?? null) !== JSON.stringify(after.textFit ?? null)) {
    fields.add('textFit')
  }
  if (before.kind === 'text' && after.kind === 'text' && (before.subtitleAnimation ?? null) !== (after.subtitleAnimation ?? null)) {
    fields.add('subtitleAnimation')
  }
  if (fields.has('start') || fields.has('end')) {
    fields.add('start')
    fields.add('end')
  }
  return [...fields]
}

export function mergeComposition(scene: Composition, edits: CompositionChanges): Composition {
  const layers = new Map(scene.layers.map(layer => [layer.id, layer]))
  for (const { id, value, fields } of edits.changes) {
    if (!value) {
      layers.delete(id)
      continue
    }
    if (!fields) {
      layers.set(id, value)
      continue
    }
    const current = layers.get(id)
    if (current?.kind !== value.kind) continue
    const edited = new Set(fields)
    const updates = Object.entries(value).filter(([field]) =>
      field !== 'id' && field !== 'kind' && edited.has(field) && (Object.hasOwn(current, field) ||
        (current.kind === 'text' && (field === 'textFit' || field === 'subtitleAnimation'))),
    )
    const clearFit = current.kind === 'text' && current.textFit && value.kind === 'text' &&
      edited.has('text') && current.text !== value.text && !edited.has('textFit')
    layers.set(id, { ...current, ...(clearFit ? { textFit: null } : {}), ...Object.fromEntries(updates) })
  }
  const groupMap = new Map((edits.groups ?? scene.groups).map(group => [group.id, group]))
  for (const change of edits.groupChanges ?? []) {
    if (change.value) groupMap.set(change.id, change.value)
    else groupMap.delete(change.id)
  }
  const groups = [...groupMap.values()]
  const retained = new Set(groups.map(group => group.id))
  const removed = new Set(scene.groups.filter(group => !retained.has(group.id)).map(group => group.id))
  const remaining = [...layers.values()].filter(layer => !layer.groupId || !removed.has(layer.groupId))
  const next = { ...scene, groups, layers: mergeLayerOrder(remaining, edits.order ?? []) }
  if (scene.sceneTransitions || edits.transitionChanges?.length) {
    const transitions = new Map(scene.sceneTransitions?.map(cut => [sceneTransitionKey(cut), cut]))
    for (const change of edits.transitionChanges ?? []) {
      const key = sceneTransitionKey(change)
      if (change.value) transitions.set(key, change.value)
      else transitions.delete(key)
    }
    next.sceneTransitions = [...transitions.values()].filter(cut => !removed.has(cut.fromGroupId) && !removed.has(cut.toGroupId))
  }
  return next
}

export function makeSoundLayer(layerId: string, soundId: string, start: number, frames: number, fps: number): SoundLayer {
  const sound = getSoundEffect(soundId)
  if (!sound) throw new Error('Choose a bundled sound effect.')
  return {
    id: layerId, name: sound.name, kind: 'sound', soundId, start, end: Math.min(frames, start + Math.ceil(sound.duration * fps)),
    sourceOffset: 0, volume: .65, groupId: null, hidden: false, x: 0, y: 0, width: 1, height: 1, opacity: 1,
  }
}

export function makeLayer<K extends VisualLayerKind>(kind: K, layerId: string, start: number, end: number): Extract<Layer, { kind: K }>
export function makeLayer(kind: VisualLayerKind, layerId: string, start: number, end: number): Layer {
  const common = { id: layerId, start, end, x: .14, y: .36, width: .72, height: .25, opacity: 1, hidden: false, groupId: null }
  switch (kind) {
    case 'text':
      return { ...common, kind, name: 'Text', text: 'Write a title', font: 'Inter', weight: 700, size: .074, color: '#fff4df', align: 'left' }
    case 'image':
      return { ...common, kind, name: 'Image', height: .42, assetId: null, fit: 'cover' }
    case 'shape':
      return { ...common, kind, name: 'Shape', width: .24, height: .16, shape: 'rectangle', color: '#daff69' }
    case 'motion':
      return { ...common, kind, name: 'Stage artwork', x: 0, y: 0, width: 1, height: 1,
        part: { type: 'stage', style: 'animation-diagram', stage: 'studio' } }
    case 'action':
      return {
        ...common, kind, name: '2D action', x: 0, y: 0, width: 1, height: .74,
        visual: {
          stage: 'studio', shot: 'medium', subject: 'ball',
          before: 'The ball is on the left.', action: 'The ball rolls across the surface.', payoff: 'It comes to rest on the right.',
          actors: [{ id: 'ball', model: 'ball', keys: [[0, -1, 0, 90, 'still'], [25, -.6, 0, 90, 'roll'], [100, 1, 0, 90, 'still']] }],
        },
      }
    case 'background':
      return { ...common, kind, name: 'Background', x: 0, y: 0, width: 1, height: 1, color: '#121310' }
    case 'effect':
      return { ...common, kind, name: 'Effect', effect: 'grain', intensity: .3, targetId: null }
  }
}

export function detachLayer(scene: Composition, layerId: string): Composition {
  const layer = scene.layers.find(item => item.id === layerId)
  const group = layer?.groupId ? scene.groups.find(item => item.id === layer.groupId) : undefined
  if (!layer || !group) return scene
  const start = Math.max(layer.start, group.start)
  const end = Math.max(start + 1, Math.min(layer.end, group.end))
  const detached = parseLayer({
    ...layer, start, end, groupId: null,
    x: group.x + .5 + (layer.x - .5) * group.scale, y: group.y + .5 + (layer.y - .5) * group.scale,
    width: layer.width * group.scale, height: layer.height * group.scale,
    ...(layer.kind === 'text' ? { size: layer.size * group.scale } : {}),
    ...(layer.kind === 'sound' ? { sourceOffset: Math.min(scene.output.duration * scene.output.fps, layer.sourceOffset + start - layer.start) } : {}),
    hidden: layer.hidden || group.hidden || layer.start >= group.end || layer.end <= group.start,
    opacity: layer.opacity * group.opacity,
  }, scene.output.duration * scene.output.fps)
  return { ...scene, layers: scene.layers.map(item => item.id === layerId ? detached : item) }
}
