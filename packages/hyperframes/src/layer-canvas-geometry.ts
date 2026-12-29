import type { Composition, Layer, LayerGroup } from './layers'
import { planMotion } from './action-scene/motion-painter'
import { layerArt, transformArtBounds } from './layer-art-render'
import { sampleSceneCamera } from './scene-camera'
import type { LayerPosition, LayerTiming, LayerTimingOverride } from './layer-runtime'

export interface CanvasBounds { x: number; y: number; width: number; height: number }

export interface CanvasLayerHit {
  id: string
  groupId: string | null
  bounds: CanvasBounds
  /** Unclipped layout for selection handles and opposite-corner scaling. */
  layout?: CanvasBounds
  /** Output scale applied to a child position by its grouped parent. */
  parentScale: number
}

export interface CanvasLayerGeometryOptions {
  timing?: LayerTimingOverride
  position?: LayerPosition
  hasImage: (assetId: string) => boolean
}

export type CanvasPaintUnit =
  | { kind: 'layer'; layer: Layer }
  | { kind: 'group'; group: LayerGroup; layers: Layer[] }

const bounce = [[0, .3], [.2, 1.1], [.4, .9], [.6, 1.03], [.8, .97], [1, 1]] as const
const heartbeat = [[0, 1], [.14, 1.3], [.28, 1], [.42, 1.3], [.7, 1], [1, 1]] as const

function ease(time: number) {
  return 1 - (1 - Math.max(0, Math.min(time, 1))) ** 3
}

function interpolate(time: number, keys: readonly (readonly [number, number])[]) {
  const index = keys.findIndex(([position]) => time <= position)
  if (index <= 0) return index === 0 ? keys[0]![1] : keys.at(-1)![1]
  const [start, from] = keys[index - 1]!
  const [end, to] = keys[index]!
  return from + (to - from) * (time - start) / (end - start)
}

export function canvasTimingFor(item: LayerTiming, timing?: LayerTimingOverride): LayerTiming {
  const preview = Array.isArray(timing)
    ? timing.find(candidate => candidate.id === item.id)
    : (timing as LayerTiming | undefined)?.id === item.id ? timing as LayerTiming : undefined
  return preview ?? item
}

export function canvasItemVisible(item: LayerTiming & { hidden: boolean }, frame: number, timing?: LayerTimingOverride): boolean {
  const { start, end } = canvasTimingFor(item, timing)
  return !item.hidden && start <= frame && frame < end
}

export function canvasEffectActive(scene: Composition, effect: Extract<Layer, { kind: 'effect' }>, frame: number, timing?: LayerTimingOverride): boolean {
  const group = effect.groupId ? scene.groups.find(item => item.id === effect.groupId) : undefined
  return canvasItemVisible(effect, frame, timing) && (!group || canvasItemVisible(group, frame, timing)) && effect.opacity * effect.intensity > 0
}

export interface CanvasEffectTransform {
  offset: number
  scale: number
  wipe: number
  opacity: number
  opacityFactors: number[]
}

/**
 * The shared transform used by both painting and editor hit geometry. The
 * values follow the order in which the renderer applies active target effects.
 */
export function canvasEffectTransform(scene: Composition, id: string, frame: number, timing: LayerTimingOverride | undefined, width: number, height: number): CanvasEffectTransform {
  let offset = 0, scale = 1, wipe = 1, opacity = 1
  const opacityFactors: number[] = []
  for (const layer of scene.layers) {
    if (layer.kind !== 'effect' || layer.targetId !== id || !canvasEffectActive(scene, layer, frame, timing)) continue
    const { start, end } = canvasTimingFor(layer, timing)
    const progress = (frame - start) / Math.max(1, end - start - 1)
    const amount = layer.intensity * layer.opacity
    if (layer.effect === 'snap') {
      offset = (1 - ease(progress)) * amount * 75
      const factor = 1 - (1 - ease(progress)) * amount
      opacity *= factor
      opacityFactors.push(factor)
    }
    if (layer.effect === 'wipe') wipe = 1 - (1 - ease(progress)) * amount
    if (layer.effect === 'bounce') {
      scale *= 1 + (interpolate(progress, bounce) - 1) * amount
      const factor = 1 - (1 - ease(progress / .6)) * amount
      opacity *= factor
      opacityFactors.push(factor)
    }
    if (layer.effect === 'heartbeat') scale *= 1 + (interpolate(progress, heartbeat) - 1) * amount
  }
  return { offset, scale, wipe, opacity, opacityFactors }
}

/** Mirrors the renderer's group-as-one-item order while retaining child order. */
export function canvasPaintUnits(scene: Composition): CanvasPaintUnit[] {
  const groups = new Map(scene.groups.map(group => [group.id, group]))
  const painted = new Set<string>()
  const units: CanvasPaintUnit[] = []
  for (const layer of scene.layers) {
    const group = layer.groupId ? groups.get(layer.groupId) : undefined
    if (layer.kind === 'sound') continue
    if (!group) { units.push({ kind: 'layer', layer }); continue }
    if ((layer.kind !== 'effect' || layer.effect === 'grain' || layer.effect === 'particles') && !painted.has(group.id)) {
      painted.add(group.id)
      units.push({ kind: 'group', group, layers: scene.layers.filter(child => child.groupId === group.id) })
    }
  }
  return units
}

function transformEffectBounds(bounds: CanvasBounds, width: number, height: number, effect: CanvasEffectTransform): CanvasBounds {
  return {
    x: width / 2 + (bounds.x - width / 2) * effect.scale,
    y: effect.offset + height / 2 + (bounds.y - height / 2) * effect.scale,
    width: bounds.width * effect.scale,
    height: bounds.height * effect.scale,
  }
}

function groupBounds(bounds: CanvasBounds, group: LayerGroup, width: number, height: number, position?: LayerPosition): CanvasBounds {
  const x = position?.id === group.id ? position.x : group.x
  const y = position?.id === group.id ? position.y : group.y
  return {
    x: x * width + width / 2 + (bounds.x - width / 2) * group.scale,
    y: y * height + height / 2 + (bounds.y - height / 2) * group.scale,
    width: bounds.width * group.scale,
    height: bounds.height * group.scale,
  }
}

function intersection(a: CanvasBounds, b: CanvasBounds): CanvasBounds | null {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.width, b.x + b.width)
  const bottom = Math.min(a.y + a.height, b.y + b.height)
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null
}

function clipForEffect(width: number, height: number, effect: CanvasEffectTransform): CanvasBounds | null {
  if (effect.wipe <= 0) return null
  return transformEffectBounds({ x: 0, y: 0, width: width * effect.wipe, height }, width, height, effect)
}

function layerBounds(scene: Composition, layer: Layer, frame: number, options: CanvasLayerGeometryOptions, motion: ReturnType<typeof planMotion>, clipReveal = true): CanvasBounds | null {
  if (layer.kind === 'effect' || layer.kind === 'sound' || !canvasItemVisible(layer, frame, options.timing) || layer.opacity <= 0) return null
  if (layer.kind === 'image' && (!layer.assetId || !options.hasImage(layer.assetId))) return null
  const { width, height } = scene.output
  if (layer.kind === 'shape' && layer.link) {
    const link = layerArt.linkPoints(scene, layer, frame, options.timing, options.position, options.hasImage)
    return link ? layerArt.linkBounds(link) : null
  }
  if (layer.kind === 'motion') {
    const box = motion.bounds(layer)
    const effect = canvasEffectTransform(scene, layer.id, frame, options.timing, width, height)
    if (!box || effect.opacity <= 0) return null
    const bounds = transformEffectBounds(box, width, height, effect)
    if (!clipReveal || effect.wipe >= 1) return bounds
    const clip = clipForEffect(width, height, effect)
    return clip && intersection(bounds, clip)
  }
  const x = options.position?.id === layer.id ? options.position.x : layer.x
  const y = options.position?.id === layer.id ? options.position.y : layer.y
  const boxWidth = layer.width * width, boxHeight = layer.height * height
  const effect = canvasEffectTransform(scene, layer.id, frame, options.timing, boxWidth, boxHeight)
  if (effect.opacity <= 0) return null
  let bounds = transformEffectBounds({ x: 0, y: 0, width: boxWidth, height: boxHeight }, boxWidth, boxHeight, effect)
  if (clipReveal && effect.wipe < 1) {
    const clip = clipForEffect(boxWidth, boxHeight, effect)
    const clipped = clip && intersection(bounds, clip)
    if (!clipped) return null
    bounds = clipped
  }
  if (layer.keyframes) {
    const animation = layerArt.sample(layer, frame, width, height, options.timing)
    if (animation.opacity <= 0 || animation.reveal <= 0) return null
    if (clipReveal && animation.reveal < 1) {
      const clipped = intersection(bounds, { x: 0, y: 0, width: boxWidth * animation.reveal, height: boxHeight })
      if (!clipped) return null
      bounds = clipped
    }
    bounds = transformArtBounds(bounds, boxWidth, boxHeight, animation)
  }
  return { ...bounds, x: bounds.x + x * width, y: bounds.y + y * height }
}

export function canvasLayoutBounds(scene: Composition, layer: Layer, group: LayerGroup | undefined, frame: number,
  options: CanvasLayerGeometryOptions, motion = planMotion(scene, frame, options.timing, options.position)): CanvasBounds | null {
  let bounds = layerBounds(scene, layer, frame, options, motion, false)
  if (!bounds || !group) return bounds
  const { width, height } = scene.output
  const camera = sampleSceneCamera(group.camera, layer, frame, canvasTimingFor(group, options.timing))
  if (camera) bounds = {
    x: camera.x * width + bounds.x * camera.scale, y: camera.y * height + bounds.y * camera.scale,
    width: bounds.width * camera.scale, height: bounds.height * camera.scale,
  }
  const effect = canvasEffectTransform(scene, group.id, frame, options.timing, width, height)
  return groupBounds(transformEffectBounds(bounds, width, height, effect), group, width, height, options.position)
}

function hitBounds(scene: Composition, layer: Layer, group: LayerGroup | undefined, frame: number, options: CanvasLayerGeometryOptions, motion: ReturnType<typeof planMotion>): { bounds: CanvasBounds; parentScale: number } | null {
  const { width, height } = scene.output
  let bounds = layerBounds(scene, layer, frame, options, motion)
  if (!bounds) return null
  if (!group) {
    const clipped = intersection(bounds, { x: 0, y: 0, width, height })
    return clipped ? { bounds: clipped, parentScale: 1 } : null
  }
  if (!canvasItemVisible(group, frame, options.timing) || group.opacity <= 0) return null
  const groupEffect = canvasEffectTransform(scene, group.id, frame, options.timing, width, height)
  if (groupEffect.opacity <= 0) return null
  const camera = sampleSceneCamera(group.camera, layer, frame, canvasTimingFor(group, options.timing))
  if (camera) bounds = {
    x: camera.x * width + bounds.x * camera.scale, y: camera.y * height + bounds.y * camera.scale,
    width: bounds.width * camera.scale, height: bounds.height * camera.scale,
  }
  bounds = intersection(bounds, { x: 0, y: 0, width, height })
  if (!bounds) return null
  bounds = transformEffectBounds(bounds, width, height, groupEffect)
  if (groupEffect.wipe < 1) {
    const effectClip = clipForEffect(width, height, groupEffect)
    if (!effectClip) return null
    bounds = intersection(bounds, effectClip)
    if (!bounds) return null
  }
  bounds = groupBounds(bounds, group, width, height, options.position)
  if (groupEffect.wipe < 1) {
    const effectClip = clipForEffect(width, height, groupEffect)
    if (!effectClip) return null
    const transformedClip = groupBounds(effectClip, group, width, height, options.position)
    bounds = intersection(bounds, transformedClip)
    if (!bounds) return null
  }
  const clipped = intersection(bounds, { x: 0, y: 0, width, height })
  return clipped ? { bounds: clipped, parentScale: group.scale * groupEffect.scale * (camera?.scale ?? 1) } : null
}

/**
 * Returns selectable layout boxes in the same bottom-to-top order as the
 * renderer. Effect rows never represent selectable content, and clipping,
 * timing, visibility, and media availability are applied before hit testing.
 */
export function canvasLayerGeometry(scene: Composition, frame: number, options: CanvasLayerGeometryOptions): CanvasLayerHit[] {
  const hits: CanvasLayerHit[] = []
  const motion = planMotion(scene, frame, options.timing, options.position)
  for (const unit of canvasPaintUnits(scene)) {
    const layers = unit.kind === 'layer' ? [unit.layer] : unit.layers
    const group = unit.kind === 'group' ? unit.group : undefined
    for (const layer of layers) {
      const hit = hitBounds(scene, layer, group, frame, options, motion)
      if (!hit) continue
      hits.push({ id: layer.id, groupId: layer.groupId, bounds: hit.bounds, parentScale: hit.parentScale,
        layout: canvasLayoutBounds(scene, layer, group, frame, options, motion) ?? hit.bounds })
    }
  }
  return hits
}
