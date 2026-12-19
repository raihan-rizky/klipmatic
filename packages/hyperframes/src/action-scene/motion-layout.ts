import type { Composition, MotionLayer, LayerGroup } from '../layers'
import type { LayerPosition, LayerTimingOverride } from '../layer-runtime'
import type { ScreenActor } from './cameras'
import type { MotionActor, MotionShot } from './motion-data'
import type { actionProps } from './props'
import type { actionState, ActorState } from './state'

type Pour = ReturnType<ReturnType<typeof actionProps>['setPour']>
interface Box { x: number; y: number; width: number; height: number }

export interface MotionPlacement {
  layer: MotionLayer
  screen: ScreenActor
  origin: ScreenActor
  scaleY: number
  pose: ActorState
  seconds: number
  pour?: Pour
}

export interface MotionFrame {
  actors: Map<string, MotionPlacement>
  active: Set<string>
  bounds(layer: MotionLayer): Box | undefined
  target(layer: MotionLayer, id?: string): MotionPlacement | undefined
  transform(layer: MotionLayer): { dx: number; dy: number; sx: number; sy: number }
  rawBounds(layer: MotionLayer): Box | undefined
}

// Serializable for the isolated HTML bundle.
export function motionLayout(state: ReturnType<typeof actionState>, props: ReturnType<typeof actionProps>) {
  const defaultShot: MotionShot = { at: 0, center: 0, widthScale: .22, heightScale: .31,
    anchor: .475, portraitFloor: .56, landscapeFloor: .73 }

  return function planMotion(scene: Composition, frame: number, timing?: LayerTimingOverride, position?: LayerPosition): MotionFrame {
    const { width, height, fps } = scene.output
    const groups = new Map(scene.groups.map(group => [group.id, group]))
    const actors = new Map<string, MotionPlacement>()
    const active = new Set<string>()
    const ranges = Array.isArray(timing) ? timing : timing ? [timing] : []
    const transform = (layer: MotionLayer) => ({
      dx: (position?.id === layer.id ? position.x : layer.x) * width,
      dy: (position?.id === layer.id ? position.y : layer.y) * height,
      sx: layer.width, sy: layer.height,
    })
    const interval = (item: MotionLayer | LayerGroup) => ranges.find(range => range.id === item.id) ?? item
    const visible = (item: MotionLayer | LayerGroup) => {
      const { start, end } = interval(item)
      return !item.hidden && item.opacity > 0 && start <= frame && frame < end
    }
    const progress = ({ start, end }: { start: number; end: number }) =>
      Math.min(100, Math.max(0, (frame - start) * 100 / Math.max(1, end - start - 1)))

    for (const layer of scene.layers) {
      if (layer.kind !== 'motion' || !visible(layer)) continue
      const group = layer.groupId ? groups.get(layer.groupId) : undefined
      if (group && !visible(group)) continue
      active.add(layer.id)
      if (layer.part.type !== 'actor') continue
      const part: MotionActor = layer.part
      const range = interval(layer)
      const seconds = Math.max(1, range.end - range.start - 1) / fps
      const pose = state.sample(part.actor, progress(range), seconds, part.style)
      const at = progress(group ? interval(group) : range)
      const shots = group?.motionShots
      const insert = shots?.[1]
      const shot = insert && insert.at <= at ? insert : shots?.[0] ?? defaultShot
      const scale = Math.min(width * shot.widthScale, height * shot.heightScale)
      const floor = height * (height > width ? shot.portraitFloor : shot.landscapeFloor)
      const direction = Math.sin(pose.yaw) < -.12 ? -1 : 1
      const depthScale = part.style === 'animation-diagram' ? .27 : .24
      const project = (x: number, z: number): ScreenActor => ({
        x: width * shot.anchor + (x - shot.center) * scale, y: floor + z * scale * depthScale,
        scale, direction,
      })
      const { dx, dy, sx, sy } = transform(layer)
      const neutral = project(pose.x, pose.z)
      const screen = { ...neutral, x: neutral.x + dx, y: neutral.y + dy, scale: scale * sx }
      const first = part.actor.keys[0]!
      const projectedOrigin = project(first[1], first[2])
      const origin = { ...projectedOrigin, x: projectedOrigin.x + dx, y: projectedOrigin.y + dy }
      const anchor = part.pourAnchor
      let pour: Pour | undefined
      if (anchor) {
        const authored = props.setPour(pose, neutral, project(anchor.x, anchor.z), anchor.model)
        pour = { ...authored,
          x: screen.x + (authored.x - neutral.x) * sx, y: screen.y + (authored.y - neutral.y) * sy,
          tipX: screen.x + (authored.tipX - neutral.x) * sx, tipY: screen.y + (authored.tipY - neutral.y) * sy,
        }
      }
      actors.set(layer.id, { layer, screen, origin, pose, scaleY: scale * sy, seconds, pour })
    }

    function target(layer: MotionLayer, id?: string) {
      const actor = id ? actors.get(id) : undefined
      return actor?.layer.groupId === layer.groupId ? actor : undefined
    }

    function rawBounds(layer: MotionLayer): Box | undefined {
      if (!active.has(layer.id)) return
      const part = layer.part
      if (part.type === 'stage') return { x: 0, y: 0, width, height }
      const source = target(layer, part.type === 'actor' ? layer.id : part.sourceId)
      if (!source) return
      const { screen, scaleY, pour } = source
      if (part.type === 'actor') {
        const animal = part.actor.model === 'cat' || part.actor.model === 'dog'
        const human = part.actor.model === 'person'
        const x = pour?.x ?? screen.x, y = pour?.y ?? screen.y
        const lean = human ? source.pose.weight('crouch', 'reach', 'offer', 'pet', 'sit') : 0
        const top = human ? 2.55 - lean * .8 : animal ? 1.19 : part.actor.model === 'plant' ? 1 : .65
        const across = screen.scale * (animal || pour ? 2.14 : human ? 1.5 : 1.08)
        return { x: x - across / 2, y: y - scaleY * top, width: across, height: scaleY * (top + .12) }
      }
      if (part.type === 'fill') {
        const vessel = source.layer.part
        if (vessel.type !== 'actor' || (vessel.actor.model !== 'mug' && vessel.actor.model !== 'bowl')) return
        const bowl = vessel.actor.model === 'bowl'
        const fill = source.pose.weight('full')
        if (part.style === 'animation-diagram') {
          if (fill <= .002) return
          const lip = bowl ? -.18 : -.432
          const top = -.057 + (lip + .094) * fill - .016
          const rx = screen.scale * (bowl ? .36 : .245)
          return { x: screen.x - rx, y: screen.y + top * scaleY, width: 2 * rx, height: -top * scaleY }
        }
        if (fill <= (bowl ? .25 : .001)) return
        const rx = screen.scale * (bowl ? .28 * fill : .207 * Math.min(1, .55 + fill))
        const ry = scaleY * (bowl ? .061 : .048 + .008 * fill)
        const y = screen.y - scaleY * (bowl ? .176 : .414 + .022 * fill)
        return { x: screen.x - rx, y: y - ry, width: 2 * rx, height: 2 * ry }
      }
      const destination = target(layer, part.targetId)
      if (part.targetId && !destination) return
      if (part.type === 'distance') {
        const end = destination?.screen ?? source.origin
        const x = Math.min(screen.x, end.x) - width * .012
        const y = Math.min(screen.y, end.y)
        return { x, y, width: Math.abs(screen.x - end.x) + width * .024, height: Math.abs(screen.y - end.y) + width * .08 }
      }
      if (!destination || !pour || pour.amount < .07) return
      const cup = destination.screen
      const vessel = destination.layer.part
      const rim = cup.y - destination.scaleY * (vessel.type === 'actor' && vessel.actor.model === 'bowl' ? .18 : .432)
      if (part.type === 'ripple') return { x: cup.x - cup.scale * .17, y: rim - destination.scaleY * .056,
        width: cup.scale * .34, height: destination.scaleY * .112 }
      const margin = cup.scale * .036
      return { x: Math.min(cup.x, pour.tipX) - margin, y: Math.min(pour.tipY, rim) - margin,
        width: Math.abs(cup.x - pour.tipX) + margin * 2, height: Math.abs(rim - pour.tipY) + margin * 2 }
    }

    function bounds(layer: MotionLayer) {
      const box = rawBounds(layer)
      if (!box || layer.part.type === 'actor') return box
      const { dx, dy, sx, sy } = transform(layer)
      const centerX = layer.part.type === 'stage' ? 0 : box.x + box.width / 2
      const centerY = layer.part.type === 'stage' ? 0 : box.y + box.height / 2
      return { x: centerX + dx + (box.x - centerX) * sx, y: centerY + dy + (box.y - centerY) * sy,
        width: box.width * sx, height: box.height * sy }
    }
    return { actors, target, active, transform, rawBounds, bounds }
  }
}
