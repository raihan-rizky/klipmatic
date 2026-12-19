import { findMotionStyle, type MotionStyleId } from '../motion-styles'
import { actionStages, parseActionActor, type ActionActor, type ActionScene } from './data'

export type MotionActor = {
  type: 'actor'
  style: MotionStyleId
  actor: ActionActor
  targetId?: string
  vessel?: true
  pourAnchor?: { model: 'mug' | 'bowl'; x: number; z: number }
}

export type MotionGraphic = {
  type: 'distance' | 'stream' | 'ripple' | 'fill'
  style: MotionStyleId
  sourceId: string
  targetId?: string
}

export type MotionPart = MotionActor | MotionGraphic | { type: 'stage'; style: MotionStyleId; stage: ActionScene['stage'] }

export interface MotionShot {
  at: number
  center: number
  widthScale: number
  heightScale: number
  anchor: number
  portraitFloor: number
  landscapeFloor: number
}

const invalid = () => new Error('The 2D motion track is invalid.')
const timelineId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/

function object(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid()
  return input as Record<string, unknown>
}

function range(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw invalid()
  return value
}

function id(value: unknown) {
  if (typeof value !== 'string' || !timelineId.test(value)) throw invalid()
  return value
}

export function parseMotionPart(input: unknown): MotionPart {
  const value = object(input)
  const style = findMotionStyle(value.style)?.id
  if (!style) throw invalid()
  const type = value.type
  if (type === 'stage') {
    const stage = actionStages.find(option => option === value.stage)
    if (!stage) throw invalid()
    return { type, style, stage }
  }
  const targetId = value.targetId === undefined ? undefined : id(value.targetId)
  if (type === 'actor') {
    const actor = parseActionActor(value.actor)
    if (actor.target || (value.vessel !== undefined && (value.vessel !== true || (actor.model !== 'mug' && actor.model !== 'bowl')))) {
      throw invalid()
    }
    let pourAnchor: MotionActor['pourAnchor']
    if (value.pourAnchor !== undefined) {
      const anchor = object(value.pourAnchor)
      if (actor.model !== 'kettle' || (anchor.model !== 'mug' && anchor.model !== 'bowl')) throw invalid()
      pourAnchor = { model: anchor.model, x: range(anchor.x, -2.6, 2.6), z: range(anchor.z, -1.6, 1.6) }
    }
    return { type, style, actor, ...(targetId ? { targetId } : {}),
      ...(value.vessel === true ? { vessel: true } : {}), ...(pourAnchor ? { pourAnchor } : {}) }
  }
  if (type !== 'distance' && type !== 'stream' && type !== 'ripple' && type !== 'fill') throw invalid()
  const sourceId = id(value.sourceId)
  if (sourceId === targetId || ((type === 'stream' || type === 'ripple') && !targetId)) throw invalid()
  return { type, style, sourceId, ...(targetId ? { targetId } : {}) }
}

export function parseMotionShots(input: unknown): MotionShot[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > 2) throw invalid()
  const shots = input.map(value => {
    const shot = object(value)
    return { at: range(shot.at, 0, 100), center: range(shot.center, -3.1, 3.1),
      widthScale: range(shot.widthScale, .02, 1), heightScale: range(shot.heightScale, .02, 1),
      anchor: range(shot.anchor, 0, 1), portraitFloor: range(shot.portraitFloor, 0, 1),
      landscapeFloor: range(shot.landscapeFloor, 0, 1) }
  })
  if (shots[0]!.at !== 0 || (shots[1] && shots[1].at <= 0)) throw invalid()
  return shots
}
