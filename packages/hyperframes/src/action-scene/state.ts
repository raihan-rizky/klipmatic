import type { ActionActor, ActionPose } from './data'
import type { MotionStyleId } from '../motion-styles'

export type Point = [number, number, number]
export interface ActorState {
  x: number; z: number; yaw: number; progress: number
  stride: number; speed: number; second: number
  weight(...poses: ActionPose[]): number
}

// This factory also runs inside the isolated legacy renderer. It has no closure dependencies.
export function actionState() {
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t
  const ease = (t: number) => t * t * (3 - 2 * t)
  const rad = Math.PI / 180
  const subtract = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
  const norm = (a: Point): Point => {
    const length = Math.hypot(...a) || 1
    return [a[0] / length, a[1] / length, a[2] / length]
  }
  const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  const scale = (v: Point, s: number): Point => [v[0] * s, v[1] * s, v[2] * s]
  const add = (a: Point, b: Point): Point => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]

  function sample(actor: ActionActor, percent: number, duration = 3, style?: MotionStyleId): ActorState {
    const endIndex = actor.keys.findIndex((key, index) => index > 0 && percent <= key[0])
    const index = endIndex < 0 ? actor.keys.length - 1 : endIndex
    const from = actor.keys[index - 1]!, to = actor.keys[index]!
    const u = Math.min(1, Math.max(0, (percent - from[0]) / (to[0] - from[0])))
    const t = style === 'animation-diagram' ? .72 * u + .28 * ease(u) : style === 'editorial-cutout' ? 1 - (1 - u) ** 2.6 : ease(u)
    const turn = (to[3] - from[3] + 540) % 360 - 180
    let traveled = 0
    for (let i = 1; i < index; i++) {
      const a = actor.keys[i - 1]!, b = actor.keys[i]!
      traveled += Math.hypot(a[1] - b[1], a[2] - b[2])
    }
    const distance = Math.hypot(from[1] - to[1], from[2] - to[2])
    return {
      x: lerp(from[1], to[1], t), z: lerp(from[2], to[2], t), yaw: (from[3] + turn * t) * rad,
      stride: (traveled + t * distance) * Math.PI * 3.7,
      speed: Math.min(1, distance * 100 / (to[0] - from[0]) / duration * 6 * u * (1 - u)),
      second: percent / 100 * duration, progress: percent / 100,
      weight: (...poses) => Number(poses.includes(from[4])) * (1 - t) + Number(poses.includes(to[4])) * t,
    }
  }

  function joint(root: Point, foot: Point, pole: Point, first: number, second: number): Point {
    const delta = subtract(foot, root)
    const direction = norm(delta)
    const length = Math.min(first + second - .001, Math.max(Math.abs(first - second) + .001, Math.hypot(...delta)))
    const along = (first * first - second * second + length * length) / (2 * length)
    const height = Math.sqrt(Math.max(0, first * first - along * along))
    const bend = norm(subtract(pole, scale(direction, dot(pole, direction))))
    return add(root, add(scale(direction, along), scale(bend, height)))
  }

  return { sample, joint, lerp }
}
