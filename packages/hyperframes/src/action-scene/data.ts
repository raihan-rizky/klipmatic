import { findMotionStyle, type MotionStyleId } from '../motion-styles'

export const actionPoses = {
  cat: ['stand', 'alert', 'retreat', 'walk', 'sit', 'sniff', 'eat', 'relax'],
  dog: ['stand', 'alert', 'retreat', 'walk', 'sit', 'sniff', 'eat', 'relax'],
  person: ['stand', 'walk', 'stop', 'crouch', 'reach', 'offer', 'pet', 'sit'],
  kettle: ['still', 'pour'], mug: ['empty', 'full'], bowl: ['empty', 'full'],
  book: ['closed', 'open'], box: ['closed', 'open'], phone: ['off', 'on'],
  ball: ['still', 'roll'], plant: ['still'], treat: ['still', 'placed', 'gone'],
} as const

export type ActorModel = keyof typeof actionPoses
export type ActionPose = (typeof actionPoses)[ActorModel][number]
export type ActionKey = [percent: number, x: number, z: number, yaw: number, pose: ActionPose]
export interface ActionActor { id: string; model: ActorModel; keys: ActionKey[]; color?: string; target?: string }
export const actionStages = ['room', 'table', 'studio'] as const
export const actionShots = ['wide', 'medium', 'detail'] as const
export interface ActionScene {
  stage: typeof actionStages[number]
  shot: typeof actionShots[number]
  subject: string
  before: string
  action: string
  payoff: string
  actors: ActionActor[]
  motionStyle?: MotionStyleId
}

const idPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,23}$/
const error = () => new Error('The 2D action or keyframes are invalid.')

function record(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw error()
  return input as Record<string, unknown>
}

function id(input: unknown): string {
  if (typeof input !== 'string' || !idPattern.test(input)) throw error()
  return input
}

function bounded(input: unknown, low: number, high: number, integer = false): number {
  if (typeof input !== 'number' || !Number.isFinite(input) || input < low || input > high || (integer && !Number.isInteger(input))) throw error()
  return input
}

function cue(input: unknown): string {
  if (typeof input !== 'string' || !input.trim() || input.length > 180 || input.includes('\0')) throw error()
  return input
}

export function parseActionActor(input: unknown): ActionActor {
  const item = record(input)
  if (typeof item.model !== 'string' || !Object.hasOwn(actionPoses, item.model) || !Array.isArray(item.keys) ||
      item.keys.length < 2 || item.keys.length > 8) throw error()
  const model = item.model as ActorModel
  const poses: readonly string[] = actionPoses[model]
  const keys = item.keys.map((key): ActionKey => {
    if (!Array.isArray(key) || key.length !== 5 || !poses.includes(key[4])) throw error()
    return [bounded(key[0], 0, 100, true), bounded(key[1], -2.6, 2.6), bounded(key[2], -1.6, 1.6), bounded(key[3], -180, 180), key[4]]
  })
  if (keys[0]![0] !== 0 || keys.at(-1)![0] !== 100 || keys.some((key, i) => i > 0 && keys[i - 1]![0] >= key[0])) throw error()
  const actor: ActionActor = { id: id(item.id), model, keys }
  if (item.target !== undefined) actor.target = id(item.target)
  if (item.color !== undefined) {
    if (typeof item.color !== 'string' || !/^#[a-fA-F0-9]{6}$/.test(item.color)) throw error()
    actor.color = item.color.toLowerCase()
  }
  return actor
}

export function parseActionScene(input: unknown): ActionScene {
  const { stage, shot, subject: rawSubject, before, action, payoff, actors: rawActors, motionStyle } = record(input)
  const style = findMotionStyle(motionStyle)
  if (motionStyle !== undefined && !style) throw error()
  if (!actionStages.includes(stage as ActionScene['stage']) || !actionShots.includes(shot as ActionScene['shot']) ||
      !Array.isArray(rawActors) || !rawActors.length || rawActors.length > 5) throw error()
  const subject = id(rawSubject)
  const actors = rawActors.map(parseActionActor)
  const ids = new Set(actors.map(actor => actor.id))
  if (ids.size !== actors.length || !ids.has(subject) ||
      actors.some(actor => actor.target && (!ids.has(actor.target) || actor.target === actor.id))) throw error()
  return { stage: stage as ActionScene['stage'], shot: shot as ActionScene['shot'], subject,
    before: cue(before), action: cue(action), payoff: cue(payoff), actors, ...(style ? { motionStyle: style.id } : {}) }
}
