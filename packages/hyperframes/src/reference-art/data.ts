export const ACTORS = ['chair', 'broker', 'dean', 'agent', 'clerk', 'trader'] as const
export const GESTURES = ['explain', 'point', 'offer', 'receive', 'listen', 'celebrate'] as const
export const MESHES = ['box', 'sphere', 'cylinder', 'cone', 'torus', 'lathe', 'loft', 'tube'] as const
export const MATERIALS = ['matte', 'metal', 'glass', 'stone', 'wood', 'glow'] as const

type Vec3 = [number, number, number]
export interface PoseTiming {
  window?: [number, number]
  travel?: [number, number][]
  interpolation?: 'smooth' | 'linear' | 'hold'
  poseFps?: number
}
export type SamplePose = (part: PoseTiming, progress: number, duration: number) => number
export type CameraStop = [number, number, number, number, number, number, number]
export interface ModelPart extends PoseTiming {
  mesh: typeof MESHES[number]
  at: Vec3
  size: Vec3
  color: string
  material: typeof MATERIALS[number]
  rotation?: Vec3
  spin?: Vec3
  to?: Vec3
  parent?: number
  profile?: [number, number][]
  stations?: number[][]
}
export interface ArtModel {
  view: [number, number]
  orbit: number
  projection?: 'orthographic' | 'perspective'
  cameraStops?: CameraStop[]
  parts: ModelPart[]
  light?: Vec3
  floor?: {y: number; color: string}
  lighting?: {key: string; fill: string; ambient: number}
}
export interface PaintedPiece extends PoseTiming {
  d: string
  color: string
  surface: 'flat' | 'ink' | 'paper' | 'foil' | 'luminous'
  stroke: number
  shade?: string
  pivot?: [number, number]
  shift?: [number, number]
  swing?: number
  parent?: number
}
export interface FlatFigure {
  actor: typeof ACTORS[number]
  gesture: typeof GESTURES[number]
  facing: 'left' | 'right'
  crop: 'full' | 'bust'
}

function invalid(): never { throw new Error('Invalid illustrated layer geometry.') }
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid()
  return value as Record<string, unknown>
}
function option<T extends string>(value: unknown, options: readonly T[]): T {
  if (!options.includes(value as T)) invalid()
  return value as T
}
function number(value: unknown, low: number, high: number) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < low || value > high) invalid()
  return value
}
function vector<N extends 2 | 3>(value: unknown, length: N, low: number, high: number): N extends 3 ? Vec3 : [number, number] {
  if (!Array.isArray(value) || value.length !== length) invalid()
  return value.map(n => number(n, low, high)) as N extends 3 ? Vec3 : [number, number]
}
export function parseFigure(raw: unknown): FlatFigure {
  const value = object(raw)
  return { actor: option(value.actor, ACTORS), gesture: option(value.gesture, GESTURES),
    facing: option(value.facing ?? 'right', ['left', 'right']), crop: option(value.crop ?? 'full', ['full', 'bust']) }
}
function poseTiming(v: Record<string, unknown>): PoseTiming {
  const timing: PoseTiming = {}
  if (v.window !== undefined) {
    timing.window = vector(v.window, 2, 0, 100)
    if (timing.window[1] <= timing.window[0]) invalid()
  }
  if (v.travel !== undefined) {
    if (!Array.isArray(v.travel) || v.travel.length < 2 || v.travel.length > 16) invalid()
    timing.travel = v.travel.map((pair): [number,number] => {
      if (!Array.isArray(pair) || pair.length !== 2) invalid()
      return [number(pair[0],0,100), number(pair[1],-2,2)]
    })
    if (timing.travel[0]![0] !== 0 || timing.travel.at(-1)![0] !== 100 ||
        timing.travel.some(([t],i,stops) => i > 0 && t <= stops[i-1]![0])) invalid()
  }
  if (v.interpolation !== undefined) timing.interpolation = option(v.interpolation, ['smooth','linear','hold'] as const)
  if (v.poseFps !== undefined) timing.poseFps = number(v.poseFps,1,30)
  return timing
}
export function parsePainting(raw: unknown): PaintedPiece[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > 48) invalid()
  return raw.map((item, index) => {
    const p = object(item)
    if (typeof p.d !== 'string' || p.d.length > 1536 || !/^[Mm][\s\d.,+eEMmLlHhVvCcSsQqTtAaZz-]+$/.test(p.d) ||
        !/[LlHhVvCcSsQqTtAa]/.test(p.d) || !/\d/.test(p.d) ||
        p.d.match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g)?.some(n => Math.abs(Number(n)) > 10000)) invalid()
    const hex = (v: unknown) => typeof v === 'string' && /^#[a-f\d]{6}$/i.test(v) ? v : invalid()
    const piece: PaintedPiece = { ...poseTiming(p), d: p.d, color: hex(p.color), stroke: number(p.stroke ?? 0, 0, 20),
      surface: option(p.surface ?? 'flat', ['flat','ink','paper','foil','luminous']) }
    if (p.shade !== undefined) piece.shade = hex(p.shade)
    if (p.pivot !== undefined) piece.pivot = vector(p.pivot, 2, -200, 200)
    if (p.shift !== undefined) piece.shift = vector(p.shift, 2, -200, 200)
    if (p.swing !== undefined) piece.swing = number(p.swing, -360, 360)
    if (p.parent !== undefined) {
      piece.parent = number(p.parent, 0, index-1)
      if (!Number.isInteger(piece.parent)) invalid()
    }
    return piece
  })
}
export function parseModel(raw: unknown): ArtModel {
  const value = object(raw)
  if (!Array.isArray(value.parts) || !value.parts.length || value.parts.length > 64) invalid()
  const hex = (v: unknown) => typeof v === 'string' && /^#[a-f\d]{6}$/i.test(v) ? v : invalid()
  const light = value.light === undefined ? undefined : vector(value.light, 3, -4, 4)
  if (light && !light.some(v => v !== 0)) invalid()
  const floor = value.floor === undefined ? undefined : object(value.floor)
  const lighting = value.lighting === undefined ? undefined : object(value.lighting)
  let cameraStops: CameraStop[] | undefined
  if (value.cameraStops !== undefined) {
    if (!Array.isArray(value.cameraStops) || value.cameraStops.length < 2 || value.cameraStops.length > 8) invalid()
    cameraStops = value.cameraStops.map(k => {
      if (!Array.isArray(k) || k.length !== 7) invalid()
      return [number(k[0],0,100),number(k[1],-720,720),number(k[2],-89,89),number(k[3],.2,6),
        number(k[4],-4,4),number(k[5],-4,4),number(k[6],-4,4)]
    })
    if (cameraStops[0]![0] !== 0 || cameraStops.at(-1)![0] !== 100 ||
        cameraStops.some(([t],i,stops) => i > 0 && t <= stops[i-1]![0])) invalid()
  }
  return { view: vector(value.view ?? [18, 12], 2, -180, 180), orbit: number(value.orbit ?? 0, -180, 180),
    ...(cameraStops && {cameraStops}),
    ...(value.projection !== undefined && {projection:option(value.projection, ['orthographic','perspective'] as const)}),
    ...(light && {light}), ...(floor && {floor: {y:number(floor.y,-4,4), color:hex(floor.color)}}),
    ...(lighting && {lighting: {key:hex(lighting.key), fill:hex(lighting.fill), ambient:number(lighting.ambient,0,1)}}),
    parts: value.parts.map((rawPart, i) => {
      const v = object(rawPart)
      if (typeof v.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(v.color)) invalid()
      const part: ModelPart = { ...poseTiming(v), mesh: option(v.mesh, MESHES), at: vector(v.at, 3, -8, 8), size: vector(v.size, 3, .002, 16),
        material: option(v.material ?? 'matte', MATERIALS), color: v.color }
      if (v.parent !== undefined) {
        part.parent = number(v.parent, 0, i - 1)
        if (!Number.isInteger(part.parent)) invalid()
      }
      if (v.to !== undefined) part.to = vector(v.to, 3, -8, 8)
      if (v.spin !== undefined) part.spin = vector(v.spin, 3, -720, 720)
      if (v.rotation !== undefined) part.rotation = vector(v.rotation, 3, -360, 360)
      if (part.mesh === 'lathe') {
        if (!Array.isArray(v.profile) || v.profile.length < 2 || v.profile.length > 24) invalid()
        const profile = v.profile.map(p => vector(p, 2, -1, 1))
        if (profile.some((p, j) => p[0] < 0 || (j > 0 && p[1] < profile[j - 1]![1]))) invalid()
        part.profile = profile
      }
      if (part.mesh === 'loft' || part.mesh === 'tube') {
        const size = part.mesh === 'loft' ? 5 : 4
        if (!Array.isArray(v.stations) || v.stations.length < 2 || v.stations.length > 32) invalid()
        part.stations = v.stations.map(s => {
          if (!Array.isArray(s) || s.length !== size) invalid()
          return s.map((n,j) => number(n, j < 3 ? -1 : 0, 1))
        })
      }
      return part
    }) }
}
