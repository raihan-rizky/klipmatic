import type { ActionActor, ActionScene } from './data'
import { actionCameras, type ScreenActor } from './cameras'
import { actionCreatures } from './creatures'
import { actionCutout } from './cutout'
import { actionDiagram } from './diagram'
import { actionProps } from './props'
import { actionState, type ActorState } from './state'
import { actionWorld, type Drawing } from './world'

export interface StagedActor {
  actor: ActionActor
  pose: ActorState
  screen: ScreenActor
  targetScreen?: ScreenActor
  pour?: ReturnType<ReturnType<typeof actionProps>['setPour']>
}

// The legacy bundle serializes this factory with its dependencies.
export function actionPainter(
  world: ReturnType<typeof actionWorld>,
  state: ReturnType<typeof actionState>,
  cameras: ReturnType<typeof actionCameras>,
  creatures: ReturnType<typeof actionCreatures>,
  props: ReturnType<typeof actionProps>,
  diagram: ReturnType<typeof actionDiagram>,
  cutout: ReturnType<typeof actionCutout>,
) {
  return function drawAction(
    ctx: Drawing, scene: ActionScene, width: number, height: number, frame: number, start: number, end: number, fps: number,
  ) {
    const duration = Math.max(1, end - start - 1)
    const seconds = duration / fps
    const percent = 100 * Math.min(1, Math.max(0, (frame - start) / duration))
    const portrait = height > width
    const stageHeight = height * (portrait ? .78 : .92)
    const isDiagram = scene.motionStyle === 'animation-diagram'
    const isCutout = scene.motionStyle === 'editorial-cutout'
    const poses = new Map(scene.actors.map(actor => [actor.id, state.sample(actor, percent, seconds, scene.motionStyle)]))
    const view = isDiagram ? diagram.view(scene, poses, width, height)
      : isCutout ? cutout.view(scene, poses, width, height, seconds, start === 0)
      : cameras.view(scene, poses, width, stageHeight)
    const actors = scene.actors.map((actor): StagedActor => {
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
    if (isDiagram) {
      diagram.backdrop(ctx, scene.stage, width, height)
      diagram.measurement(ctx, scene, actors, width, height)
    } else if (isCutout) cutout.backdrop(ctx, scene.stage, width, height)
    else world.backdrop(ctx, scene.stage, width, stageHeight, height)
    for (const { actor, pose, screen, pour } of actors) {
      const animal = actor.model === 'cat' || actor.model === 'dog'
      world.shadow(ctx, pour?.x ?? screen.x, screen.y, screen.scale * (animal ? .94 : .62), screen.scale * .14,
        (isDiagram ? .14 : .36) * (1 - pose.weight('gone')) * (1 - .46 * (pour?.amount ?? 0)))
    }
    for (const { actor, pose, screen, targetScreen, pour } of actors) {
      ctx.save()
      ctx.translate(pour?.x ?? screen.x, pour?.y ?? screen.y)
      ctx.scale(screen.scale * (pour?.direction ?? screen.direction), screen.scale)
      if (actor.model === 'cat' || actor.model === 'dog') creatures.animal(ctx, actor, pose)
      else if (actor.model === 'person') creatures.person(ctx, actor, pose, screen, targetScreen)
      else if (isDiagram && (actor.model === 'mug' || actor.model === 'bowl') &&
        actors.some(item => item.pour && item.actor.target === actor.id)) diagram.section(ctx, pose, actor.model === 'bowl')
      else props.draw(ctx, actor, pose, pour, actor.model === 'bowl' && actors.some(item => item.pour && item.actor.target === actor.id))
      ctx.restore()
    }
    for (const item of actors) {
      if (isDiagram) diagram.flow(ctx, item)
      else if (isCutout) cutout.water(ctx, item, seconds)
      else if (item.pour && item.targetScreen) props.water(ctx, item.pose, item.screen, item.targetScreen, item.pour)
    }
    if (!scene.motionStyle) world.shadeFloor(ctx, width, height, portrait)
    ctx.restore()
  }
}

const world = actionWorld()
const state = actionState()
export const drawAction = actionPainter(world, state, actionCameras(), actionCreatures(world, state), actionProps(world),
  actionDiagram(world), actionCutout(world))
