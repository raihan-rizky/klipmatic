import type { ActionActor } from './data'
import type { ActorState } from './state'
import type { actionWorld, Drawing } from './world'
import type { ScreenActor } from './cameras'

export function actionProps(world: ReturnType<typeof actionWorld>) {
  const { ellipse, line, shape, round } = world
  const ink = '#413b33'

  function mug(ctx: Drawing, color: string, fill: number) {
    ctx.beginPath()
    ctx.ellipse(.263, -.247, .151, .156, -.18, 0, Math.PI * 2)
    ctx.lineWidth = .092; ctx.strokeStyle = ink; ctx.stroke()
    ctx.lineWidth = .054; ctx.strokeStyle = color; ctx.stroke()
    ctx.beginPath()
    ctx.moveTo(-.274, -.445); ctx.lineTo(.272, -.445); ctx.lineTo(.213, -.071)
    ctx.quadraticCurveTo(.214, .022, 0, .018)
    ctx.quadraticCurveTo(-.207, .019, -.221, -.070)
    ctx.closePath(); ctx.fillStyle = ink; ctx.fill()
    ctx.beginPath()
    ctx.moveTo(-.248, -.443); ctx.lineTo(.245, -.443); ctx.lineTo(.187, -.075)
    ctx.quadraticCurveTo(.184, -.002, 0, -.002)
    ctx.quadraticCurveTo(-.18, -.002, -.201, -.073)
    ctx.closePath(); ctx.fillStyle = color; ctx.fill()
    ellipse(ctx, -.126, -.241, .043, .128, 'rgba(255,250,210,.29)', -.13)
    ellipse(ctx, 0, -.438, .266, .104, '#f7e3c2')
    ellipse(ctx, 0, -.443, .213, .069, '#4c4741')
    contents(ctx, 'mug', fill)
  }

  function contents(ctx: Drawing, vessel: 'mug' | 'bowl', fill: number) {
    if (vessel === 'bowl') {
      if (fill > .25) ellipse(ctx, 0, -.176, .28 * fill, .061, '#82b6bd')
      return
    }
    if (fill > .001) {
      ctx.save()
      ctx.globalAlpha *= Math.min(1, fill * 3)
      ellipse(ctx, 0, -.414 - fill * .022, .207 * Math.min(1, .55 + fill), .048 + .008 * fill, '#82b6bd')
      ellipse(ctx, -.045, -.428 - fill * .022, .083, .013, '#ccdfcf', -.09)
      ctx.restore()
    }
  }

  function kettle(ctx: Drawing, color: string, tilt: number, x: number, y: number) {
    ctx.translate(x, y)
    ctx.rotate(tilt)
    ctx.beginPath()
    ctx.moveTo(-.31, -.39); ctx.bezierCurveTo(-.82, -.69, -.82, .15, -.38, .058)
    ctx.lineWidth = .124; ctx.strokeStyle = ink; ctx.lineCap = 'round'; ctx.stroke()
    ctx.lineWidth = .074; ctx.strokeStyle = '#c08656'; ctx.stroke()
    ctx.beginPath()
    ctx.moveTo(.33, -.290); ctx.quadraticCurveTo(.67, -.248, .82, -.584)
    ctx.lineTo(.965, -.601); ctx.quadraticCurveTo(.865, -.016, .413, .097)
    ctx.closePath(); ctx.fillStyle = ink; ctx.fill()
    shape(ctx, [[.36, -.268], [.68, -.268], [.853, -.57], [.915, -.579], [.775, -.187], [.44, .057]], color)
    ellipse(ctx, .001, -.132, .47, .362, ink)
    ellipse(ctx, .005, -.135, .442, .339, color)
    ellipse(ctx, -.117, -.178, .214, .241, 'rgba(255,250,215,.18)', .21)
    ellipse(ctx, -.021, -.45, .318, .082, ink)
    ellipse(ctx, -.016, -.471, .29, .066, color)
    round(ctx, -.108, -.586, .189, .115, .038, ink)
    round(ctx, -.08, -.575, .149, .072, .03, '#d5a66f')
  }

  function setPour(s: ActorState, kettle: ScreenActor, target: ScreenActor, vessel: 'mug' | 'bowl') {
    const amount = s.weight('pour')
    const tilt = amount * .56
    const direction = target.x >= kettle.x ? 1 : -1
    const tipX = .947 * Math.cos(tilt) + .591 * Math.sin(tilt)
    const tipY = .947 * Math.sin(tilt) - .591 * Math.cos(tilt)
    const rimY = target.y - (vessel === 'mug' ? .432 : .18) * target.scale
    const gap = Math.abs(target.x - kettle.x) / kettle.scale
    const restX = Math.min(0, gap - .96)
    const pourX = Math.min(.46, gap - tipX - .16)
    const pourY = (rimY - kettle.y) / kettle.scale - tipY - .58
    const x = kettle.x + direction * kettle.scale * (restX + (pourX - restX) * amount)
    const y = kettle.y + kettle.scale * (-.23 + (pourY + .23) * amount)
    return {
      tilt, direction, x, y, rimY, amount,
      tipX: x + kettle.scale * direction * tipX, tipY: y + kettle.scale * tipY,
    }
  }

  function water(ctx: Drawing, s: ActorState, from: ScreenActor, to: ScreenActor, pour: ReturnType<typeof setPour>) {
    const { amount: flow, tipX, tipY, rimY } = pour
    if (flow < .18) return
    ctx.save()
    ctx.globalAlpha *= Math.min(1, (flow - .18) * 5)
    ctx.beginPath()
    ctx.moveTo(tipX, tipY)
    ctx.quadraticCurveTo(tipX + (to.x - tipX) * .7, tipY + (rimY - tipY) * .22, to.x, rimY)
    ctx.lineCap = 'round'; ctx.strokeStyle = '#8ec2c9'; ctx.lineWidth = from.scale * .08; ctx.stroke()
    ctx.strokeStyle = '#d2ebe0'; ctx.lineWidth = from.scale * .027; ctx.stroke()
    for (const i of [-1, 1]) {
      const ripple = (s.second * 6 + i * .2 + 1) % 1
      ellipse(ctx, to.x + i * to.scale * .14 * ripple, rimY - Math.sin(ripple * Math.PI) * to.scale * .23,
        to.scale * .019, to.scale * .027, '#d1e9da', i * .3)
    }
    ctx.restore()
  }

  function draw(ctx: Drawing, actor: ActionActor, s: ActorState, pour?: ReturnType<typeof setPour>, liquid = false, showContents = true) {
    const data = { fill: s.weight('full'), open: s.weight('open') }
    if (actor.model === 'mug') { mug(ctx, actor.color ?? '#55847e', showContents ? data.fill : 0); return }
    if (actor.model === 'kettle') {
      kettle(ctx, actor.color ?? '#bd6043', pour?.tilt ?? s.weight('pour') * .56, 0, pour ? 0 : -.23)
      return
    }
    if (actor.model === 'bowl') {
      ellipse(ctx, 0, -.112, .408, .123, ink)
      ellipse(ctx, 0, -.126, .385, .097, actor.color ?? '#ba6a40')
      ellipse(ctx, 0, -.182, .391, .112, '#f1d7ac')
      ellipse(ctx, 0, -.180, .31, .079, '#684b39')
      if (showContents && data.fill > .25) {
        if (liquid) contents(ctx, 'bowl', data.fill)
        else for (const [x, y] of [[-.20, -.16], [-.11, -.198], [.04, -.155], [.177, -.179], [.103, -.215]]) {
          ellipse(ctx, x!, y!, .057, .033, '#d3a272', .4)
        }
      }
      return
    }
    if (actor.model === 'treat') {
      ctx.save(); ctx.globalAlpha *= (1 - s.weight('gone'))
      for (const [x, y] of [[-.074, -.038], [.047, -.047], [.115, -.021]]) {
        ellipse(ctx, x!, y!, .060, .030, '#744537', -.3)
        ellipse(ctx, x!, y! - .009, .047, .024, '#ad7449', -.3)
      }
      ctx.restore()
      return
    }
    if (actor.model === 'ball') {
      ctx.save(); ctx.translate(0, -.27); ctx.rotate(s.stride)
      ellipse(ctx, 0, 0, .28, .28, ink)
      ellipse(ctx, 0, 0, .257, .257, actor.color ?? '#c98254')
      ellipse(ctx, .009, .012, .203, .072, '#f4cd7b', -.48)
      ellipse(ctx, -.095, -.116, .062, .045, '#efbd8e', -.35)
      ctx.restore(); return
    }
    if (actor.model === 'phone') {
      round(ctx, -.215, -.591, .43, .59, .061, ink)
      round(ctx, -.184, -.558, .369, .524, .04, s.weight('on') > .55 ? (actor.color ?? '#91b5a8') : '#555d54')
      round(ctx, -.062, -.537, .124, .024, .012, ink)
      return
    }
    if (actor.model === 'book' || actor.model === 'box') {
      const cover = actor.color ?? (actor.model === 'book' ? '#936357' : '#bf925e')
      const h = actor.model === 'book' ? .18 : .44
      round(ctx, -.37, -h, .74, h, .035, ink)
      round(ctx, -.337, -h + .028, .674, h - .052, .018, actor.model === 'book' ? '#e3cda6' : cover)
      shape(ctx, [[-.377, -h], [.374, -h], [.339 - .47 * data.open, -h - .067 - .51 * data.open],
        [-.35, -h - .07]], cover)
      return
    }
    round(ctx, -.19, -.37, .38, .36, .05, '#a4654e')
    for (const sign of [-1, 1]) {
      ellipse(ctx, sign * .15, -.68, .14, .282, actor.color ?? '#637d5f', sign * .66)
      line(ctx, [[0, -.38], [sign * .12, -.67], [sign * .18, -.86]], '#40584f', .022)
    }
  }
  return { draw, setPour, water, contents }
}
