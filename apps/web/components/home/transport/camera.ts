import { DURATION, type TransportFrame } from './state'

type Vector = [number, number, number]

function unit(x: number, y: number, z: number): Vector {
  const length = Math.hypot(x, y, z)
  return [x / length, y / length, z / length]
}

export function cameraAt(frame: TransportFrame, aspect: number) {
  const { lift, clip } = frame
  const orbit = .033 * Math.sin(frame.seconds / DURATION * Math.PI * 2)
  const target: Vector = [-.35 + clip.origin[0] * .20 * lift, .06 + .18 * lift, .12 + .28 * lift]
  const forward = unit(.26 + orbit - .12 * lift, -.75 + .13 * lift, -1)
  const right = unit(-forward[2], 0, forward[0])
  const up: Vector = [-right[2] * forward[1], right[2] * forward[0] - right[0] * forward[2], right[0] * forward[1]]
  const roll = .045 - .027 * lift
  const tilted = (a: Vector, b: Vector, angle: number) =>
    a.map((value, i) => value * Math.cos(angle) + b[i]! * Math.sin(angle)) as Vector
  const focal = 2.7
  const distance = Math.max(5.58, 4.74 * focal / aspect) + .62 + .10 * lift
  const eye = target.map((value, i) => value - forward[i]! * distance) as Vector

  return { eye, right: tilted(right, up, roll), up: tilted(up, right, -roll), forward, focal }
}
