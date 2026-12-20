import type { Layer, LayerGroup } from './layers'

export const CAMERA_MOVES = ['locked', 'push-in', 'pull-out', 'pan-left', 'pan-right'] as const
export interface SceneCamera {
  move: typeof CAMERA_MOVES[number]
  amount: number
}

// Also embedded in the isolated export player. Offsets are output fractions.
export function sampleSceneCamera(camera: SceneCamera | undefined, layer: Layer, frame: number,
  timing: Pick<LayerGroup, 'start' | 'end'>) {
  if (!camera || camera.move === 'locked' || !camera.amount || layer.kind === 'background' ||
      layer.kind === 'effect' || layer.kind === 'sound' ||
      (layer.kind === 'text' && (layer.subtitleAnimation != null || layer.textFit?.verticalAlign))) return null
  const t = Math.max(0, Math.min(1, (frame - timing.start) / Math.max(1, timing.end - timing.start - 1)))
  const travel = t * t * (3 - 2 * t)
  const pan = camera.move === 'pan-left' || camera.move === 'pan-right'
  const extra = camera.amount * (pan ? 1 : camera.move === 'push-in' ? travel : 1 - travel)
  // A pan travels across the overscan of a slightly enlarged illustration.
  const focusX = pan ? (camera.move === 'pan-left' ? 1 - travel : travel) : .5
  return { scale: 1 + extra, x: -extra * focusX, y: -extra * .40 }
}
