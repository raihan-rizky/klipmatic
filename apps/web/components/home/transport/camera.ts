import type { TransportFrame } from './state'

type Vector = [number, number, number]

function unit(x: number, y: number, z: number): Vector {
  const length = Math.hypot(x, y, z)
  return [x / length, y / length, z / length]
}

export function cameraAt(frame: TransportFrame, aspect: number) {
  const lift = frame.lift
  const target: Vector = [-.40 + .23 * lift, .07 + .13 * lift, .1 + .24 * lift]
  const forward = unit(.26 - .15 * lift, -.77 + .11 * lift, -1)
  const right = unit(-forward[2], 0, forward[0])
  const up: Vector = [
    right[1] * forward[2] - right[2] * forward[1],
    right[2] * forward[0] - right[0] * forward[2],
    right[0] * forward[1] - right[1] * forward[0],
  ]
  const roll = .045 - .018 * lift
  const axis = (a: Vector, b: Vector, theta: number): Vector =>
    a.map((n, i) => n * Math.cos(theta) + b[i]! * Math.sin(theta)) as Vector
  const focal = 2.7
  const distance = Math.max(5.45, 4.72 * focal / aspect) + .62 - .1 * lift
  return {
    eye: target.map((n, i) => n - forward[i]! * distance) as Vector,
    right: axis(right, up, roll), up: axis(up, right, -roll), forward, focal,
  }
}
