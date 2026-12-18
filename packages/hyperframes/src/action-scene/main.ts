import type { ActionScene } from './data'
import { actionCameras } from './cameras'
import { actionCreatures } from './creatures'
import { actionProps } from './props'
import { actionState } from './state'
import { actionWorld, type Drawing } from './world'

// The legacy bundle serializes this factory with its dependencies.
export function actionPainter(
  world: ReturnType<typeof actionWorld>,
  state: ReturnType<typeof actionState>,
  cameras: ReturnType<typeof actionCameras>,
  creatures: ReturnType<typeof actionCreatures>,
  props: ReturnType<typeof actionProps>,
) {
  return function drawAction(
    ctx: Drawing, scene: ActionScene, width: number, height: number, frame: number, start: number, end: number, fps: number,
  ) {
    const duration = Math.max(1, end - start - 1)
    const percent = 100 * Math.min(1, Math.max(0, (frame - start) / duration))
    const portrait = height > width
    const stageHeight = height * (portrait ? .78 : .92)
    const poses = new Map(scene.actors.map(actor => [actor.id, state.sample(actor, percent, duration / fps)]))
    const view = cameras.view(scene, poses, width, stageHeight)
    const actors = scene.actors.map(actor => {
      const target = scene.actors.find(candidate => candidate.id === actor.target)
      const pose = poses.get(actor.id)!
      const screen = view.get(actor.id)!
      const targetScreen = target && view.get(target.id)
      const pour = actor.model === 'kettle' && targetScreen && (target?.model === 'mug' || target?.model === 'bowl')
        ? props.setPour(pose, screen, targetScreen, target.model) : undefined
      return { actor, pose, screen, targetScreen, pour }
    }).sort((a, b) => a.pose.z - b.pose.z)

    ctx.save()
    ctx.beginPath()
    ctx.rect(0, 0, width, height)
    ctx.clip()
    world.backdrop(ctx, scene.stage, width, stageHeight, height)
    for (const { actor, pose, screen, pour } of actors) {
      const animal = actor.model === 'cat' || actor.model === 'dog'
      world.shadow(ctx, pour?.x ?? screen.x, screen.y, screen.scale * (animal ? .94 : .62), screen.scale * .14,
        .36 * (1 - pose.weight('gone')) * (1 - .46 * (pour?.amount ?? 0)))
    }
    for (const { actor, pose, screen, targetScreen, pour } of actors) {
      ctx.save()
      ctx.translate(pour?.x ?? screen.x, pour?.y ?? screen.y)
      ctx.scale(screen.scale * (pour?.direction ?? screen.direction), screen.scale)
      if (actor.model === 'cat' || actor.model === 'dog') creatures.animal(ctx, actor, pose)
      else if (actor.model === 'person') creatures.person(ctx, actor, pose, screen, targetScreen)
      else props.draw(ctx, actor, pose, pour, actor.model === 'bowl' && actors.some(item => item.pour && item.actor.target === actor.id))
      ctx.restore()
    }
    for (const { pose, screen, targetScreen, pour } of actors) {
      if (pour && targetScreen) props.water(ctx, pose, screen, targetScreen, pour)
    }
    world.shadeFloor(ctx, width, height, portrait)
    ctx.restore()
  }
}

const world = actionWorld()
const state = actionState()
export const drawAction = actionPainter(world, state, actionCameras(), actionCreatures(world, state), actionProps(world))
