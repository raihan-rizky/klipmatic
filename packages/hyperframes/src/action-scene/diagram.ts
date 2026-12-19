import type { ActionScene } from './data'
import type { ScreenActor } from './cameras'
import type { ActorState } from './state'
import type { StagedActor } from './main'
import type { actionWorld, Drawing } from './world'

// This factory also runs in the isolated HTML renderer.
export function actionDiagram(world: ReturnType<typeof actionWorld>) {
  const paper = '#edf0e9', ink = '#18343e', guide = '#256678', traceInk = '#61858a', waterInk = '#297e9b'
  const isAnimal = (item: { model: string }) => item.model === 'cat' || item.model === 'dog'

  function view(scene: ActionScene, poses: ReadonlyMap<string, ActorState>, w: number, h: number) {
    const actors = scene.actors.filter(actor => actor.model !== 'plant' || actor.id === scene.subject)
    const xs = actors.flatMap(actor => actor.keys.map(key => key[1]))
    const left = Math.min(...xs), right = Math.max(...xs)
    const human = actors.some(actor => actor.model === 'person')
    const comparison = human && actors.some(isAnimal)
    const zoom = scene.shot === 'detail' ? 1.9 : scene.shot === 'medium' ? 2.25 : 2.65
    const span = comparison ? Math.max(4.6, 2 * Math.max(Math.abs(left), Math.abs(right)) + 1.55) : Math.max(zoom, right - left + 1.65)
    const scale = Math.min(w * .84 / span, h * (human ? .21 : .36))
    const center = comparison ? 0 : (left + right) / 2
    const ground = h * (h > w ? .55 : .72)
    const result = new Map<string, ScreenActor>()
    for (const [id, pose] of poses) result.set(id, {
      x: w * .475 + (pose.x - center) * scale, y: ground + pose.z * scale * .27,
      scale, direction: Math.sin(pose.yaw) < -.12 ? -1 : 1,
    })
    return result
  }

  function backdrop(ctx: Drawing, _stage: ActionScene['stage'], w: number, h: number) {
    ctx.fillStyle = paper
    ctx.fillRect(0, 0, w, h)
    const ground = h * (h > w ? .55 : .72)
    const step = w * .058
    for (let x = w * .09; x < w * .91; x += step) {
      for (let y = ground - h * .34; y < ground + h * .035; y += step) {
        world.ellipse(ctx, x, y, w * .0014, w * .0014, '#b7c8c1')
      }
    }
    world.line(ctx, [[w * .075, ground], [w * .88, ground]], '#afc4bd', w * .002)
  }

  function measurement(ctx: Drawing, scene: ActionScene, actors: StagedActor[], w: number, h: number) {
    if (actors.some(item => item.pour)) return
    const animal = actors.find(item => isAnimal(item.actor))
    const human = actors.find(item => item.actor.model === 'person')
    const subject = animal && human ? animal : actors.find(item => item.actor.id === scene.subject)!
    const partner = animal && human ? human : actors.find(item => item.actor.id === subject.actor.target && !item.pose.weight('gone'))
    const current = subject.screen
    const first = subject.actor.keys[0]!
    const anchor = partner?.screen ?? {
      x: current.x + (first[1] - subject.pose.x) * current.scale,
      y: current.y + (first[2] - subject.pose.z) * current.scale * .27,
    }
    distance(ctx, current, anchor, w, h)
  }

  function distance(ctx: Drawing, current: { x: number; y: number }, anchor: { x: number; y: number }, w: number, h: number) {
    const depthSpan = Math.abs(anchor.y - current.y)
    const span = Math.abs(anchor.x - current.x)
    if (span < w * .018 && depthSpan < w * .013) return
    const rail = Math.min(h * (h > w ? .633 : .79), Math.max(current.y, anchor.y) + w * .063)
    // End points are projected from the live actors. A solitary subject measures from its first key.
    const lineWidth = w * .0034
    for (const point of [anchor, current]) {
      world.line(ctx, [[point.x, point.y + w * .011], [point.x, rail]], traceInk, lineWidth * .65)
      world.ellipse(ctx, point.x, point.y + w * .011, w * .006, w * .006, traceInk)
    }
    if (span < w * .018) {
      world.line(ctx, [[anchor.x, anchor.y + w * .011], [current.x, current.y + w * .011]], guide, lineWidth * 1.5)
      return
    }
    const left = Math.min(anchor.x, current.x), right = Math.max(anchor.x, current.x)
    world.line(ctx, [[left, rail], [right, rail]], guide, lineWidth * 1.7)
    const arrow = Math.min(w * .021, span * .24)
    for (const sign of [-1, 1]) {
      const x = sign < 0 ? left : right
      world.shape(ctx, [[x, rail], [x - sign * arrow, rail - arrow * .46], [x - sign * arrow, rail + arrow * .46]], ink)
    }
    for (let x = left + w * .06; x < right - w * .032; x += w * .06) {
      world.line(ctx, [[x, rail], [x, rail + w * .012]], guide, lineWidth * .75)
    }
  }

  function section(ctx: Drawing, pose: ActorState, bowl: boolean, part: 'all' | 'shell' | 'liquid' = 'all') {
    const half = bowl ? .39 : .272, lip = bowl ? -.18 : -.432
    const fill = pose.weight('full')
    function outline(inset: number) {
      ctx.beginPath()
      ctx.moveTo(-half + inset, lip + inset)
      ctx.lineTo(half - inset, lip + inset)
      ctx.quadraticCurveTo(half * .83, -.045 - inset, half * .58, -.025 - inset)
      ctx.quadraticCurveTo(0, .006 - inset, -half * .58, -.025 - inset)
      ctx.quadraticCurveTo(-half * .83, -.045 - inset, -half + inset, lip + inset)
      ctx.closePath()
    }
    if (!bowl && part !== 'liquid') {
      ctx.beginPath()
      ctx.ellipse(half, -.249, .134, .143, -.17, 0, Math.PI * 2)
      ctx.lineWidth = .044; ctx.strokeStyle = ink; ctx.stroke()
    }
    if (part !== 'liquid') {
      outline(0)
      ctx.fillStyle = '#d0dfd9'; ctx.fill()
      ctx.lineWidth = .017; ctx.strokeStyle = ink; ctx.stroke()
    }
    outline(.028)
    if (part !== 'liquid') { ctx.fillStyle = '#f7faf1'; ctx.fill() }
    if (part !== 'shell' && fill > .002) {
      ctx.save(); ctx.clip()
      if (part === 'liquid') ctx.globalAlpha *= .82
      const surface = -.057 + (lip + .094) * fill
      const wave = Math.sin(pose.second * 9) * Math.min(fill, 1 - fill) * .026
      ctx.beginPath(); ctx.moveTo(-half, surface + wave)
      ctx.quadraticCurveTo(0, surface - wave, half, surface + wave)
      ctx.lineTo(half, 0); ctx.lineTo(-half, 0); ctx.closePath()
      ctx.fillStyle = '#6db5c5'; ctx.fill()
      world.line(ctx, [[-half, surface], [half, surface]], waterInk, .013)
      ctx.restore()
    }
    if (part !== 'liquid') {
      for (const f of [.26, .5, .74]) {
        const y = -.057 + (lip + .094) * f
        world.line(ctx, [[half * .51, y], [half * .77, y]], ink, .008)
      }
    }
  }

  function flow(ctx: Drawing, item: StagedActor) {
    if (!item.pour || !item.targetScreen || item.pour.amount < .07) return
    const { tipX, tipY, rimY, amount } = item.pour
    const x = item.targetScreen.x, width = item.screen.scale * .034
    const bx = tipX + (x - tipX) * .68, by = tipY + (rimY - tipY) * .20
    ctx.save()
    ctx.globalAlpha *= Math.min(1, (amount - .07) * 5)
    ctx.beginPath(); ctx.moveTo(tipX, tipY)
    ctx.quadraticCurveTo(bx, by, x, rimY)
    ctx.lineWidth = width * 2.3; ctx.lineCap = 'round'; ctx.strokeStyle = waterInk; ctx.stroke()
    for (let i = 0; i < 3; i++) {
      const t = (item.pose.second * 2.2 + i / 3) % 1
      const u = 1 - t
      const px = u * u * tipX + 2 * u * t * bx + t * t * x
      const py = u * u * tipY + 2 * u * t * by + t * t * rimY
      world.shape(ctx, [[px - width * .67, py - width * .7], [px, py + width * .7], [px + width * .67, py - width * .7]], '#f7faf1')
    }
    ctx.restore()
  }

  return { view, backdrop, measurement, distance, section, flow }
}
