import type { ActionScene } from './data'

export type Drawing = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

// Shared by the editable preview and the isolated export bundle.
export function actionWorld() {
  function ellipse(ctx: Drawing, x: number, y: number, rx: number, ry: number, fill: string, angle = 0) {
    ctx.beginPath()
    ctx.ellipse(x, y, Math.max(.001, rx), Math.max(.001, ry), angle, 0, Math.PI * 2)
    ctx.fillStyle = fill
    ctx.fill()
  }

  function round(ctx: Drawing, x: number, y: number, w: number, h: number, radius: number, fill: string) {
    ctx.beginPath()
    ctx.roundRect(x, y, w, h, radius)
    ctx.fillStyle = fill
    ctx.fill()
  }

  function line(ctx: Drawing, points: number[][], color: string, width: number) {
    ctx.beginPath()
    ctx.moveTo(points[0]![0]!, points[0]![1]!)
    for (const [x, y] of points.slice(1)) ctx.lineTo(x!, y!)
    ctx.strokeStyle = color
    ctx.lineWidth = width
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.stroke()
  }

  function shape(ctx: Drawing, points: number[][], color: string) {
    ctx.beginPath()
    ctx.moveTo(points[0]![0]!, points[0]![1]!)
    for (const [x, y] of points.slice(1)) ctx.lineTo(x!, y!)
    ctx.closePath()
    ctx.fillStyle = color
    ctx.fill()
  }

  function shadow(ctx: Drawing, x: number, y: number, rx: number, ry: number, alpha = .28) {
    ctx.save()
    ctx.translate(x, y)
    ctx.scale(rx, ry)
    const shade = ctx.createRadialGradient(0, 0, .18, 0, 0, 1)
    shade.addColorStop(0, 'rgba(39,32,28,' + alpha + ')')
    shade.addColorStop(1, 'rgba(39,32,28,0)')
    ctx.fillStyle = shade
    ctx.fillRect(-1, -1, 2, 2)
    ctx.restore()
  }

  function plant(ctx: Drawing, x: number, ground: number, scale: number) {
    ctx.save()
    ctx.translate(x, ground)
    ctx.scale(scale, scale)
    shape(ctx, [[-.28, -.38], [.28, -.38], [.20, 0], [-.20, 0]], '#a9634c')
    ellipse(ctx, 0, -.39, .28, .058, '#704737')
    ellipse(ctx, 0, -.40, .21, .048, '#413f2f')
    for (const side of [-1, 1]) {
      line(ctx, [[0, -.38], [side * .12, -.86], [side * .25, -1.18]], '#496252', .026)
      ellipse(ctx, side * .28, -1.10, .12, .31, side > 0 ? '#6b7452' : '#78885b', side * .72)
      ellipse(ctx, side * .17, -.82, .091, .22, '#869664', side * .95)
    }
    line(ctx, [[0, -.42], [0, -1.13], [-.08, -1.31]], '#526341', .027)
    ellipse(ctx, -.06, -1.32, .115, .25, '#627b54', -.22)
    ctx.restore()
  }

  function room(ctx: Drawing, w: number, h: number, height: number) {
    const horizon = .56 * h
    const light = ctx.createLinearGradient(0, 0, w, h)
    light.addColorStop(0, '#f3ddaa')
    light.addColorStop(.46, '#e5c89c')
    light.addColorStop(1, '#a77655')
    ctx.fillStyle = light
    ctx.fillRect(0, 0, w, h)
    round(ctx, 0, .505 * h, w, .055 * h, 0, '#b18d6f')
    round(ctx, 0, .551 * h, w, .012 * h, 0, '#e2bc8e')
    ctx.fillStyle = '#b3825e'
    ctx.fillRect(0, horizon, w, height - horizon)
    for (let column = -4; column <= 5; column++) {
      const extent = .123 + (.25 - .123) * (height - horizon) / (h - horizon)
      line(ctx, [[.51 * w + column * .123 * w, horizon], [.51 * w + column * extent * w, height]], '#a67454', .003 * w)
    }
    for (const seam of [.65, .76, .90]) line(ctx, [[0, h * seam], [w, h * seam]], '#b98662', .0015 * w)
    shape(ctx, [[.17 * w, .24 * h], [.46 * w, .24 * h], [.82 * w, .95 * h], [.29 * w, .95 * h]], 'rgba(255,226,153,.23)')
    const windowX = .14 * w, windowY = .11 * h, windowW = .33 * w, windowH = .31 * h
    round(ctx, windowX, windowY, windowW, windowH, .018 * w, '#8f6b54')
    round(ctx, windowX + .012 * w, windowY + .013 * h, windowW - .024 * w, windowH - .026 * h, .014 * w, '#b0bfa0')
    ctx.save()
    ctx.beginPath(); ctx.roundRect(windowX + .014 * w, windowY + .015 * h, windowW - .028 * w, windowH - .03 * h, .014 * w); ctx.clip()
    ellipse(ctx, .28 * w, .175 * h, .056 * w, .055 * w, '#f5dfa4')
    ellipse(ctx, .24 * w, .394 * h, .19 * w, .128 * h, '#91a17f', -.28)
    ellipse(ctx, .42 * w, .415 * h, .19 * w, .14 * h, '#829877', .18)
    ctx.restore()
    line(ctx, [[windowX + windowW / 2, windowY], [windowX + windowW / 2, windowY + windowH]], '#e7ceaa', .014 * w)
    line(ctx, [[windowX, windowY + .55 * windowH], [windowX + windowW, windowY + .55 * windowH]], '#e7ceaa', .014 * w)
    round(ctx, .12 * w, .413 * h, .376 * w, .024 * h, .008 * w, '#e6ca9e')
    shadow(ctx, .83 * w, .611 * h, .31 * w, .044 * h)
    round(ctx, .64 * w, .373 * h, .40 * w, .19 * h, .054 * w, '#607664')
    round(ctx, .618 * w, .513 * h, .43 * w, .091 * h, .036 * w, '#4c6256')
    round(ctx, .644 * w, .49 * h, .38 * w, .078 * h, .024 * w, '#77907a')
    round(ctx, .669 * w, .585 * h, .022 * w, .036 * h, .005 * w, '#594c41')
    round(ctx, .675 * w, .407 * h, .112 * w, .09 * h, .019 * w, '#d2a36a')
    line(ctx, [[.685 * w, .417 * h], [.77 * w, .417 * h], [.77 * w, .485 * h]], '#b88658', .003 * w)
    shadow(ctx, .51 * w, .82 * h, .48 * w, .138 * h, .31)
    ellipse(ctx, .51 * w, .80 * h, .458 * w, .129 * h, '#536d60', -.035)
    ellipse(ctx, .51 * w, .796 * h, .449 * w, .115 * h, '#77907c', -.035)
    ellipse(ctx, .51 * w, .792 * h, .417 * w, .101 * h, '#698474', -.035)
    plant(ctx, .087 * w, .603 * h, .146 * h)
  }

  function backdrop(ctx: Drawing, stage: ActionScene['stage'], w: number, h: number, height: number) {
    if (stage === 'room') room(ctx, w, h, height)
    else {
      const gradient = ctx.createLinearGradient(w * .05, 0, w, h)
      gradient.addColorStop(0, stage === 'table' ? '#91a194' : '#c6b29d')
      gradient.addColorStop(1, stage === 'table' ? '#415c55' : '#a98a73')
      ctx.fillStyle = gradient
      ctx.fillRect(0, 0, w, height)
      const edge = .525 * h
      const surface = ctx.createLinearGradient(0, edge, 0, height)
      surface.addColorStop(0, '#d4ad75')
      surface.addColorStop(1, '#b8845d')
      ctx.fillStyle = surface
      ctx.fillRect(0, edge, w, height - edge)
      if (stage === 'table') {
        for (let i = 1; i < 9; i++) {
          const y = edge + (i / 9) ** 1.5 * (height - edge)
          line(ctx, [[0, y], [w, y]], 'rgba(123,78,51,.17)', 2)
        }
        shape(ctx, [[.08 * w, edge], [.43 * w, edge], [.74 * w, height], [.28 * w, height]], 'rgba(255,227,173,.22)')
        plant(ctx, .897 * w, .544 * h, .13 * h)
      }
    }
  }

  function shadeFloor(ctx: Drawing, width: number, height: number, portrait: boolean) {
    const top = height * (portrait ? .625 : .745)
    const ramp = ctx.createLinearGradient(0, top, 0, top + height * .12)
    ramp.addColorStop(0, 'rgba(32,24,21,0)')
    ramp.addColorStop(.36, 'rgba(32,24,21,.69)')
    ramp.addColorStop(1, 'rgba(32,24,21,.89)')
    ctx.fillStyle = ramp
    ctx.fillRect(0, top, width, height - top)
  }

  return { ellipse, round, line, shape, shadow, backdrop, shadeFloor }
}
