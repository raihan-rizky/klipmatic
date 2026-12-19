import type { ActionActor, ActionScene } from './data'
import type { ScreenActor } from './cameras'
import type { ActorState } from './state'
import type { StagedActor } from './main'
import type { actionWorld, Drawing } from './world'

// The angles and inserts are computed from the editable keys on every seek.
export function actionCutout(world: ReturnType<typeof actionWorld>) {
  const isAnimal = (actor: ActionActor) => actor.model === 'cat' || actor.model === 'dog'
  const firstPour = (actor: ActionActor) => actor.keys.findIndex(key => key[4] === 'pour')
  const firstDrop = .30

  function view(scene: ActionScene, poses: ReadonlyMap<string, ActorState>, w: number, h: number, seconds: number, opening: boolean) {
    const subject = scene.actors.find(actor => actor.id === scene.subject)!
    const source = scene.actors.find(actor => actor.model === 'kettle' && actor.target)
    const vessel = source && scene.actors.find(actor => actor.id === source.target && (actor.model === 'mug' || actor.model === 'bowl'))
    const active = source ? firstPour(source) : -1
    const entry = active > 0 && source ? source.keys[active - 1]![0] * seconds / 100 : 0
    const time = poses.get(subject.id)!.second
    const pouringInsert = vessel && (opening ? active >= 0 && time >= entry + firstDrop : scene.shot === 'detail')
    const retreat = isAnimal(subject) && subject.keys.find(key => key[4] === 'retreat' && key[0] > 0)
    const reaction = opening && retreat && time >= retreat[0] * seconds / 100
    const detail = pouringInsert || (!vessel && (scene.shot === 'detail' || reaction))
    const focus = pouringInsert ? vessel : detail ? subject : undefined
    const visible = focus ? [focus] : scene.actors.filter(actor => actor.model !== 'plant' || actor.id === subject.id)
    const xs = visible.flatMap(actor => actor.keys.map(key => key[1]))
    const left = Math.min(...xs), right = Math.max(...xs)
    const dir = Math.sin(subject.keys[0]![3] * Math.PI / 180) < -.12 ? -1 : 1
    const center = (left + right) / 2 + (focus && isAnimal(focus) ? dir * .44 : 0)
    const padding = pouringInsert ? 1.5 : detail && isAnimal(subject) ? 1.73 : 1.86
    const scale = Math.min(w * (detail ? .93 : scene.shot === 'wide' ? .8 : .9) / Math.max(padding, right - left + padding),
      h * (detail ? .47 : .31))
    const portrait = h > w
    const anchor = pouringInsert ? .57 : (vessel ? .44 : .48)
    const ground = h * (portrait ? (detail ? .63 : .56) : (detail ? .81 : .73))
    const result = new Map<string, ScreenActor>()
    for (const [id, pose] of poses) result.set(id, {
      x: w * anchor + (pose.x - center) * scale,
      y: ground + pose.z * scale * .24,
      scale, direction: Math.sin(pose.yaw) < -.12 ? -1 : 1,
    })
    return result
  }

  function backdrop(ctx: Drawing, stage: ActionScene['stage'], w: number, h: number) {
    const portrait = h > w
    const end = h * (portrait ? .71 : .88)
    const light = ctx.createLinearGradient(w * .11, h * .17, w * .72, end)
    light.addColorStop(0, stage === 'table' ? '#ecd2a0' : '#edc592')
    light.addColorStop(.57, stage === 'table' ? '#a7855e' : '#ae734c')
    light.addColorStop(1, '#26312d')
    ctx.fillStyle = light
    ctx.fillRect(0, 0, w, h)
    world.shape(ctx, [[w * .78, 0], [w, 0], [w, end], [w * .42, end]], 'rgba(45,53,43,.20)')
    const ground = h * (portrait ? .52 : .64)
    world.shape(ctx, [[0, ground], [w, ground - h * .038], [w, end], [0, end]], 'rgba(86,54,35,.24)')
    for (let i = 0; i < 9; i++) {
      const x = w * (i % 3) * .32, y = h * (.27 + Math.floor(i / 3) * .16)
      for (let dot = 0; dot < 12; dot++) {
        const dx = ((dot * 17 + i * 3) % 29) * w * .009
        const dy = ((dot * 23 + i) % 17) * h * .009
        world.ellipse(ctx, x + dx, y + dy, w * .0013, w * .0013, 'rgba(255,246,219,.21)')
      }
    }
    const shade = ctx.createLinearGradient(0, h * (portrait ? .54 : .68), 0, end)
    shade.addColorStop(0, 'rgba(28,37,35,0)')
    shade.addColorStop(1, '#1c2523')
    ctx.fillStyle = shade
    ctx.fillRect(0, 0, w, end)
    ctx.fillStyle = '#1c2523'
    ctx.fillRect(0, end, w, h - end)
  }

  function water(ctx: Drawing, item: StagedActor, seconds: number, part: 'stream' | 'ripple' | 'both' = 'both') {
    if (!item.pour || !item.targetScreen || item.pour.amount < .07) return
    const { tipX, tipY, rimY, amount } = item.pour
    const { x, scale } = item.targetScreen
    const percent = item.pose.progress * 100
    let entry = 0
    for (let i = 1; i < item.actor.keys.length; i++) {
      const previous = item.actor.keys[i - 1]!, next = item.actor.keys[i]!
      if (previous[0] > percent) break
      if (previous[4] !== 'pour' && next[4] === 'pour') entry = previous[0] * seconds / 100
    }
    const elapsed = item.pose.second - entry
    const impactEvery = .19
    ctx.save()
    ctx.globalAlpha *= Math.min(1, (amount - .07) * 5)
    if (part !== 'ripple' && elapsed > .62 && amount > .44) {
      ctx.beginPath(); ctx.moveTo(tipX, tipY); ctx.quadraticCurveTo(x, tipY, x, rimY)
      ctx.strokeStyle = '#8fc5c9'; ctx.lineWidth = scale * .048; ctx.lineCap = 'round'; ctx.stroke()
      ctx.strokeStyle = '#d9eee5'; ctx.lineWidth = scale * .016; ctx.stroke()
    } else if (part !== 'ripple') {
      for (let i = Math.floor(elapsed / impactEvery); i >= 0 && elapsed - i * impactEvery <= firstDrop; i--) {
        const progress = (elapsed - i * impactEvery) / firstDrop
        const dropX = x + (tipX - x) * (1 - progress) ** 2, dropY = tipY + (rimY - tipY) * progress ** 2
        world.ellipse(ctx, dropX, dropY, scale * .029, scale * (.041 + .018 * progress), '#d9eee5', -.17)
      }
    }
    const impact = elapsed - firstDrop
    if (part !== 'stream' && impact >= 0) {
      const ring = impact % impactEvery / impactEvery
      ctx.globalAlpha *= 1 - .82 * ring
      ctx.beginPath(); ctx.ellipse(x, rimY, scale * (.038 + .14 * ring), scale * (.012 + .038 * ring), 0, 0, Math.PI * 2)
      ctx.strokeStyle = '#e7f2de'; ctx.lineWidth = scale * .014; ctx.stroke()
    }
    ctx.restore()
  }

  return { view, backdrop, water }
}
