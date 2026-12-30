import { BELT_LENGTH, FILM_HEIGHT, ROLLER_RADIUS, ROLLER_X } from './state'

type Point = [number, number, number]
type UV = [number, number]
export type Mesh = number[]
const SURFACE = { film: 0, graphite: 1, alloy: 2, brass: 3, lime: 4, slide: 5, ink: 6 } as const

function quad(mesh: Mesh, corners: Point[], normal: Point, material: number, uv: UV[] = [[0, 0], [1, 0], [1, 1], [0, 1]]) {
  for (const i of [0, 1, 2, 0, 2, 3]) mesh.push(...corners[i]!, ...normal, ...uv[i]!, material)
}

function box(mesh: Mesh, center: Point, size: Point, material: number, angle = 0) {
  const [x, y, z] = size.map(value => value / 2) as Point
  const transform = ([a, b, c]: Point): Point => [a * Math.cos(angle) + c * Math.sin(angle), b, c * Math.cos(angle) - a * Math.sin(angle)]
  const points: Point[] = [[-x,-y,z],[x,-y,z],[x,y,z],[-x,y,z],[-x,-y,-z],[x,-y,-z],[x,y,-z],[-x,y,-z]]
  const vertices = points.map(point => {
    const [a, b, c] = transform(point)
    return [a + center[0], b + center[1], c + center[2]] as Point
  })
  const face = (indices: number[], normal: Point) => quad(mesh, indices.map(i => vertices[i]!), transform(normal), material)
  face([0,1,2,3], [0,0,1])
  face([5,4,7,6], [0,0,-1])
  face([1,5,6,2], [1,0,0])
  face([4,0,3,7], [-1,0,0])
  face([3,2,6,7], [0,1,0])
  face([4,5,1,0], [0,-1,0])
}

// Revolve the cross-section of each machined part around its axle.
function lathe(mesh: Mesh, profile: [radius: number, height: number][], material: number, cx = 0, cz = 0, sides = 64) {
  for (let row = 0; row < profile.length - 1; row++) {
    const [r0, y0] = profile[row]!
    const [r1, y1] = profile[row + 1]!
    const length = Math.hypot(r1 - r0, y1 - y0)
    for (let i = 0; i < sides; i++) {
      const a = i * 2 * Math.PI / sides
      const b = (i + 1) * 2 * Math.PI / sides
      const point = (r: number, y: number, theta: number): Point => [cx + r * Math.cos(theta), y, cz + r * Math.sin(theta)]
      quad(mesh, [point(r0,y0,a), point(r0,y0,b), point(r1,y1,b), point(r1,y1,a)],
        [(y1-y0) / length * Math.cos((a+b)/2), (r0-r1) / length, (y1-y0) / length * Math.sin((a+b)/2)], material)
    }
  }
}

function beltPoint(distance: number): [number, number, number, number] {
  const span = 2 * ROLLER_X
  const arc = Math.PI * ROLLER_RADIUS
  if (distance < span) return [-ROLLER_X + distance, ROLLER_RADIUS, 0, 1]
  if (distance < span + arc) {
    const a = (distance - span) / ROLLER_RADIUS
    return [ROLLER_X + ROLLER_RADIUS * Math.sin(a), ROLLER_RADIUS * Math.cos(a), Math.sin(a), Math.cos(a)]
  }
  if (distance < 2 * span + arc) return [ROLLER_X - (distance - span - arc), -ROLLER_RADIUS, 0, -1]
  const a = (distance - 2 * span - arc) / ROLLER_RADIUS
  return [-ROLLER_X - ROLLER_RADIUS * Math.sin(a), -ROLLER_RADIUS * Math.cos(a), -Math.sin(a), -Math.cos(a)]
}

export function filmBand(): Mesh {
  const mesh: Mesh = []
  const halfHeight = FILM_HEIGHT / 2
  for (let i = 0; i < 192; i++) {
    const t = i / 192
    const next = (i + 1) / 192
    const [x0, z0] = beltPoint(t * BELT_LENGTH)
    const [x1, z1] = beltPoint(next * BELT_LENGTH)
    const [, , nx, nz] = beltPoint((t + next) / 2 * BELT_LENGTH)
    quad(mesh, [[x0,-halfHeight,z0],[x1,-halfHeight,z1],[x1,halfHeight,z1],[x0,halfHeight,z0]], [nx,0,nz], SURFACE.film,
      [[t*6,0],[next*6,0],[next*6,1],[t*6,1]])
  }
  return mesh
}

export function sprocket(): Mesh {
  const mesh: Mesh = []
  lathe(mesh, [[0,-1.09],[.66,-1.09],[.73,-1.04],[.73,1.03],[.66,1.07],[0,1.07]], SURFACE.graphite)
  for (const y of [-1.05, 1.06]) {
    lathe(mesh, [[.81,y-.05],[1.014,y-.05],[1.04,y-.02],[1.04,y+.03],[1.01,y+.06],[.81,y+.06],[.81,y-.05]], SURFACE.alloy)
    lathe(mesh, [[.812,y+.027],[.846,y+.057],[.859,y+.057],[.848,y+.027]], SURFACE.brass)
    lathe(mesh, [[.967,y+.058],[.980,y+.067],[.997,y+.055]], SURFACE.alloy)
    for (let i = 0; i < 6; i++) {
      const a = Math.PI * i / 3
      const cos = Math.cos(a), sin = Math.sin(a)
      box(mesh, [.52 * cos, y + .012, .52 * sin], [.74, .08, .15], SURFACE.alloy, -a)
      box(mesh, [.57 * cos, y + .053, .57 * sin], [.31, .009, .037], SURFACE.graphite, -a)
      lathe(mesh, [[.026,y+.054],[.036,y+.06],[0,y+.064]], SURFACE.brass, .751 * cos, .751 * sin, 12)
    }
    lathe(mesh, [[0,y+.02],[.28,y+.02],[.28,y+.08],[.22,y+.12],[0,y+.12]], SURFACE.alloy)
  }
  lathe(mesh, [[.13,1.17],[.14,1.2],[.12,1.25],[0,1.25]], SURFACE.brass, 0, 0, 24)
  box(mesh, [0,1.251,0], [.14,.008,.026], SURFACE.graphite)
  for (let i = 0; i < 16; i++) {
    const a = 2 * Math.PI * i / 16
    box(mesh, [.927 * Math.cos(a), 1.126, .927 * Math.sin(a)], [.065, .01, i % 4 === 0 ? .042 : .017], SURFACE.graphite, -a)
  }
  return mesh
}

export function chassis(): Mesh {
  const mesh: Mesh = []
  box(mesh, [0,-1.17,0], [6.8,.14,.58], SURFACE.graphite)
  box(mesh, [0,-1.245,0], [6.52,.03,.46], SURFACE.alloy)
  for (const x of [-ROLLER_X, ROLLER_X]) lathe(mesh, [[0,-1.38],[.29,-1.38],[.34,-1.29],[.34,-1.1],[0,-1.1]], SURFACE.graphite, x)
  return mesh
}

export function registrationHub(): Mesh {
  const mesh: Mesh = []
  lathe(mesh, [[.31,1.14],[.54,1.18],[.57,1.21],[.57,1.25],[.53,1.29],[0,1.29]], SURFACE.graphite)
  lathe(mesh, [[.493,1.28],[.517,1.299],[.528,1.294],[.537,1.277]], SURFACE.brass)
  quad(mesh, [[-.37,1.302,.37],[.37,1.302,.37],[.37,1.302,-.37],[-.37,1.302,-.37]], [0,1,0], SURFACE.ink)
  return mesh
}

export function slide(): Mesh {
  const mesh: Mesh = []
  box(mesh, [0, 0, -.033], [1.024, 1.024, .064], SURFACE.graphite)
  quad(mesh, [[-.5,-.5,0],[.5,-.5,0],[.5,.5,0],[-.5,.5,0]], [0,0,1], SURFACE.slide)
  return mesh
}

export function gateCorner(): Mesh {
  const mesh: Mesh = []
  const strips: [number, number][][] = [
    [[.025,-.03],[.228,-.03],[.295,.036],[-.035,.036]],
    [[-.035,-.27],[.028,-.205],[.028,-.059],[-.035,.007]],
  ]
  for (const outline of strips) {
    const front: Point[] = outline.map(([x,y]) => [x,y,.04])
    const back: Point[] = outline.map(([x,y]) => [x,y,-.04])
    quad(mesh, front, [0,0,1], SURFACE.lime)
    quad(mesh, [...back].reverse(), [0,0,-1], SURFACE.lime)
    for (let i = 0; i < outline.length; i++) {
      const j = (i + 1) % outline.length
      const dx = outline[j]![0] - outline[i]![0]
      const dy = outline[j]![1] - outline[i]![1]
      const length = Math.hypot(dx, dy)
      quad(mesh, [front[i]!,back[i]!,back[j]!,front[j]!], [dy/length,-dx/length,0], SURFACE.lime)
    }
  }
  return mesh
}
