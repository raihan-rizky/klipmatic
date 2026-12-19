import type { MotionLayer } from '../layers'
import { actionCreatures } from './creatures'
import { actionCutout } from './cutout'
import { actionDiagram } from './diagram'
import { motionLayout, type MotionFrame } from './motion-layout'
import { actionProps } from './props'
import { actionState } from './state'
import { actionWorld, type Drawing } from './world'

// All drawing dependencies are injected so the same painter can run in the isolated HTML bundle.
export function motionPainter(
  world: ReturnType<typeof actionWorld>,
  creatures: ReturnType<typeof actionCreatures>,
  props: ReturnType<typeof actionProps>,
  diagram: ReturnType<typeof actionDiagram>,
  cutout: ReturnType<typeof actionCutout>,
) {
  return function drawMotion(ctx: Drawing, layer: MotionLayer, layout: MotionFrame, width: number, height: number) {
    const part = layer.part
    const box = layout.rawBounds(layer)
    if (!box) return
    const isDiagram = part.style === 'animation-diagram'
    ctx.save()
    if (part.type !== 'actor') {
      const { dx, dy, sx, sy } = layout.transform(layer)
      const x = part.type === 'stage' ? 0 : box.x + box.width / 2
      const y = part.type === 'stage' ? 0 : box.y + box.height / 2
      ctx.translate(dx + x, dy + y)
      ctx.scale(sx, sy)
      ctx.translate(-x, -y)
    }
    if (part.type === 'stage') {
      if (isDiagram) diagram.backdrop(ctx, part.stage, width, height)
      else cutout.backdrop(ctx, part.stage, width, height)
      ctx.restore()
      return
    }
    const source = layout.actors.get(part.type === 'actor' ? layer.id : part.sourceId)!
    const { screen, pose, scaleY, pour } = source
    const target = layout.target(layer, part.targetId)
    if (part.type === 'actor') {
      const { actor } = part
      const animal = actor.model === 'cat' || actor.model === 'dog'
      world.shadow(ctx, pour?.x ?? screen.x, screen.y, screen.scale * (animal ? .94 : .62), scaleY * .14,
        (isDiagram ? .14 : .36) * (1 - pose.weight('gone')) * (1 - .46 * (pour?.amount ?? 0)))
      ctx.translate(pour?.x ?? screen.x, pour?.y ?? screen.y)
      ctx.scale(screen.scale * (pour?.direction ?? screen.direction), scaleY)
      if (animal) creatures.animal(ctx, actor, pose)
      else if (actor.model === 'person') creatures.person(ctx, actor, pose, screen, target?.screen)
      else if (part.vessel && isDiagram) diagram.section(ctx, pose, actor.model === 'bowl', 'shell')
      else props.draw(ctx, actor, pose, pour, false, !part.vessel)
    } else if (part.type === 'distance') {
      diagram.distance(ctx, screen, target?.screen ?? source.origin, width, height)
    } else if (part.type === 'fill') {
      const vessel = source.layer.part
      if (vessel.type === 'actor' && (vessel.actor.model === 'mug' || vessel.actor.model === 'bowl')) {
        ctx.translate(screen.x, screen.y)
        ctx.scale(screen.scale * screen.direction, scaleY)
        if (isDiagram) diagram.section(ctx, pose, vessel.actor.model === 'bowl', 'liquid')
        else props.contents(ctx, vessel.actor.model, pose.weight('full'))
      }
    } else if (target && pour && source.layer.part.type === 'actor' && target.layer.part.type === 'actor') {
      const rimY = target.screen.y - target.scaleY * (target.layer.part.actor.model === 'bowl' ? .18 : .432)
      const item = { actor: source.layer.part.actor, pose, screen, targetScreen: target.screen, pour: { ...pour, rimY } }
      if (isDiagram) diagram.flow(ctx, item)
      else cutout.water(ctx, item, source.seconds, part.type)
    }
    ctx.restore()
  }
}

const world = actionWorld()
const state = actionState()
const props = actionProps(world)
export const planMotion = motionLayout(state, props)
export const drawMotion = motionPainter(world, actionCreatures(world, state), props, actionDiagram(world), actionCutout(world))
