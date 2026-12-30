import type { Vector } from './state'

type Vertex = { point: Vector; normal: Vector }
export type Mesh = number[]

function face(mesh: Mesh, a: Vertex, b: Vertex, c: Vertex, d: Vertex) {
  for (const vertex of [a, b, c, a, c, d]) mesh.push(...vertex.point, ...vertex.normal)
}

const turn = Math.PI * 2

export function hoop(radius: number, tube: number): Mesh {
  const mesh: Mesh = []
  const around = 56, across = 16

  function vertex(ring: number, section: number): Vertex {
    const angle = ring / around * turn, cross = section / across * turn
    const a = Math.cos(angle), b = Math.sin(angle)
    const c = Math.cos(cross), d = Math.sin(cross)
    const offset = radius + tube * c
    return { point: [a * offset, b * offset, tube * d], normal: [a * c, b * c, d] }
  }

  for (let i = 0; i < around; i++) {
    for (let j = 0; j < across; j++) {
      face(mesh, vertex(i, j), vertex(i + 1, j), vertex(i + 1, j + 1), vertex(i, j + 1))
    }
  }
  return mesh
}

export function plinth(): Mesh {
  const mesh: Mesh = []
  const profile = [[0, -.22], [1.40, -.22], [1.49, -.16], [1.52, -.10], [1.52, .035],
    [1.48, .08], [1.38, .08], [1.30, .15], [0, .15]] as const

  for (let i = 0; i < profile.length - 1; i++) {
    const [r0, y0] = profile[i]!, [r1, y1] = profile[i + 1]!
    const length = Math.hypot(r1 - r0, y1 - y0)
    function vertex(radius: number, y: number, segment: number): Vertex {
      const angle = segment / 64 * turn, x = Math.cos(angle), z = Math.sin(angle)
      return { point: [radius * x, y, radius * z], normal: [(y1 - y0) * x / length, (r0 - r1) / length, (y1 - y0) * z / length] }
    }
    for (let segment = 0; segment < 64; segment++) {
      face(mesh, vertex(r0, y0, segment), vertex(r0, y0, segment + 1), vertex(r1, y1, segment + 1), vertex(r1, y1, segment))
    }
  }
  return mesh
}

export function crystal(): Mesh {
  const mesh: Mesh = []
  const corners: Vector[] = [[.73, 0, 0], [0, 0, .73], [-.73, 0, 0], [0, 0, -.73]]
  const tips: Vector[] = [[0, .96, 0], [0, -.85, 0]]

  for (const tip of tips) {
    for (let i = 0; i < corners.length; i++) {
      const a = corners[i]!, b = corners[(i + 1) % corners.length]!
      const [ux, uy, uz] = [a[0] - tip[0], a[1] - tip[1], a[2] - tip[2]]
      const [vx, vy, vz] = [b[0] - tip[0], b[1] - tip[1], b[2] - tip[2]]
      const normal: Vector = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]
      const direction = normal[1] * tip[1] < 0 ? -1 : 1
      const scale = direction / Math.hypot(...normal)
      const unit = normal.map(value => value * scale)
      for (const point of [tip, a, b]) mesh.push(...point, ...unit)
    }
  }
  return mesh
}
