import type { ShapeFrame, Vector } from './state'

function normalize(x: number, y: number, z: number): Vector {
  const length = Math.hypot(x, y, z)
  return [x / length, y / length, z / length]
}

export function cameraAt(frame: ShapeFrame) {
  const orbit = .23 + .12 * Math.sin(frame.phase)
  const eye: Vector = [8.65 * Math.sin(orbit), 1.34 + .22 * Math.cos(frame.phase), 8.65 * Math.cos(orbit)]
  const forward = normalize(-eye[0], .10 - eye[1], -eye[2])
  const right = normalize(-forward[2], 0, forward[0])
  const up: Vector = [-right[2] * forward[1], right[2] * forward[0] - right[0] * forward[2], right[0] * forward[1]]

  return { eye, forward, right, up, focal: 2.61 }
}
