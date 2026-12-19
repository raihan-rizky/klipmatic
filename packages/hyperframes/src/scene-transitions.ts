import type { Composition, LayerGroup } from './layers'
import type { LayerTimingOverride } from './layer-runtime'
import { canvasTimingFor } from './layer-canvas-geometry'

export const SCENE_TRANSITION_STYLES = ['fade-through-color', 'wipe'] as const
export const MIN_SCENE_TRANSITION_FRAMES = 3
export const MAX_SCENE_TRANSITION_FRAMES = 24

interface ScenePair { fromGroupId: string; toGroupId: string }

export interface SceneTransition extends ScenePair {
  style: typeof SCENE_TRANSITION_STYLES[number]
  durationFrames: number
}

export interface SceneTransitionChange extends ScenePair { value: SceneTransition | null }

export interface SceneCut {
  from: LayerGroup
  to: LayerGroup
  frame: number
  maxFrames: number
  color: string
  ready: boolean
  transition?: SceneTransition
}

export function sceneTransitionKey(pair: ScenePair): string {
  return `${pair.fromGroupId}:${pair.toGroupId}`
}

export function findSceneCuts(scene: Composition, timing?: LayerTimingOverride): SceneCut[] {
  const groups = scene.groups.filter(group => group.scene).map(group =>
    ({ ...group, ...canvasTimingFor(group, timing) }),
  ).sort((left, right) => left.start - right.start || left.end - right.end)
  const settings = new Map(scene.sceneTransitions?.map(setting => [sceneTransitionKey(setting), setting]))
  const visible = (group: LayerGroup, frame: number) => scene.layers.filter(layer => {
    const interval = canvasTimingFor(layer, timing)
    return layer.groupId === group.id && !layer.hidden && layer.opacity > 0 && interval.start <= frame && frame < interval.end &&
      layer.kind !== 'effect' && layer.kind !== 'sound' && (layer.kind !== 'image' || !!layer.assetId)
  })
  return groups.slice(1).flatMap((to, index) => {
    const from = groups[index]!
    const frame = to.start
    if (from.end !== frame || groups.some(group => group !== from && group !== to && group.start <= frame && group.end > frame)) return []
    const maxFrames = Math.min(MAX_SCENE_TRANSITION_FRAMES, Math.floor(Math.min(from.end - from.start, to.end - to.start) / 2))
    const setting = settings.get(sceneTransitionKey({ fromGroupId: from.id, toGroupId: to.id }))
    const incoming = visible(to, frame)
    const background = incoming.filter(layer => layer.kind === 'background').at(-1)
    return [{
      from, to, frame, maxFrames, color: background?.color ?? '#121310',
      ready: !from.hidden && !to.hidden && from.opacity > 0 && to.opacity > 0 && incoming.length > 0 && visible(from, frame - 1).length > 0,
      transition: setting && maxFrames >= MIN_SCENE_TRANSITION_FRAMES
        ? { ...setting, durationFrames: Math.min(maxFrames, setting.durationFrames) } : undefined,
    }]
  })
}

// Also embedded as a standalone function by the legacy export bundle.
export function sampleSceneTransition(cuts: readonly SceneCut[], frame: number) {
  for (const cut of cuts) {
    if (!cut.transition || !cut.ready) continue
    const before = Math.floor(cut.transition.durationFrames / 2)
    const after = cut.transition.durationFrames - before
    const distance = frame - cut.frame
    if (distance < -before || distance >= after) continue
    const coverage = distance < 0 ? 1 + distance / before : 1 - distance / after
    return { style: cut.transition.style, color: cut.color, coverage, afterCut: distance >= 0 }
  }
  return null
}
