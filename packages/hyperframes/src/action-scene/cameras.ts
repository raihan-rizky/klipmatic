import type { ActionScene } from './data'
import type { ActorState } from './state'

export interface ScreenActor { x: number; y: number; scale: number; direction: number }

export function actionCameras() {
  function view(scene: ActionScene, actors: ReadonlyMap<string, ActorState>, width: number, height: number) {
    const moving = scene.actors.filter(actor => actor.model !== 'plant' || actor.id === scene.subject)
    const range = moving.flatMap(actor => actor.keys.map(key => key[1]))
    const left = Math.min(...range), right = Math.max(...range)
    const subject = actors.get(scene.subject)!
    const human = moving.some(actor => actor.model === 'person')
    const base = (left + right) / 2
    const follow = scene.shot === 'detail' ? .14 : scene.shot === 'medium' ? .09 : .04
    const center = base + (subject.x - base) * follow
    const stages = human ? [.205, .23, .255] : scene.stage === 'table' ? [.38, .48, .56] : [.32, .38, .42]
    const framing = scene.shot === 'wide' ? 0 : scene.shot === 'medium' ? 1 : 2
    const scale = Math.min(height * stages[framing]!, width * .82 / Math.max(2, right - left + (human ? 1.68 : 1.45)))
    const horizon = scene.stage === 'table' ? .76 * height : .795 * height
    const placement = new Map<string, ScreenActor>()
    for (const [id, actor] of actors) {
      const depth = actor.z - subject.z * .12
      placement.set(id, {
        x: width * .485 + (actor.x - center) * scale,
        y: horizon + depth * scale * .27,
        scale: scale * (1 + depth * .055),
        direction: Math.sin(actor.yaw) < -.12 ? -1 : 1,
      })
    }
    return placement
  }
  return { view }
}
