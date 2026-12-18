import type { ActionActor } from './data'
import type { ActorState, actionState } from './state'
import type { actionWorld, Drawing } from './world'
import type { ScreenActor } from './cameras'

export function actionCreatures(world: ReturnType<typeof actionWorld>, state: ReturnType<typeof actionState>) {
  const { ellipse, line, shape, round } = world
  const layers = {
    outline: '#47352b', fur: '#da8848', furShade: '#9b4e32', lightFur: '#ffce85', white: '#f5dfb6',
    shoe: '#e7ceb0', fabric: '#365b54', pants: '#48544a', skin: '#b57552', skinShade: '#975a47', hair: '#392d29',
  }

  function leg(ctx: Drawing, x: number, hip: number, stride: number, speed: number, near: boolean, color: string) {
    const step = Math.sin(stride) * .23 * speed
    const ground = -.022 - Math.max(0, -Math.cos(stride)) * .13 * speed
    const root = [x, hip, 0] as [number, number, number]
    const foot = [x + step, ground, 0] as [number, number, number]
    const knee = state.joint(root, foot, [-1, 0, 0], .27, .25)
    line(ctx, [root, knee, foot], layers.outline, near ? .155 : .125)
    line(ctx, [root, knee, foot], color, near ? .113 : .093)
    ellipse(ctx, foot[0] + .043, foot[1] - .016, .108, .060, layers.outline)
    ellipse(ctx, foot[0] + .047, foot[1] - .023, .085, .042, near ? layers.white : color)
    if (near) line(ctx, [[foot[0] + .069, foot[1] - .046], [foot[0] + .084, foot[1] - .024]], '#c59d75', .011)
  }

  function animal(ctx: Drawing, actor: ActionActor, pose: ActorState) {
    const cat = actor.model === 'cat'
    const wary = pose.weight('alert', 'retreat')
    const sit = pose.weight('sit', 'relax')
    const lean = pose.weight('eat', 'sniff')
    const fur = actor.color ?? (cat ? layers.fur : '#bf9a70')
    const shade = cat ? layers.furShade : '#80664f'
    const chest = cat ? layers.white : '#eed5aa'
    const bob = Math.sin(pose.stride * 2) * .027 * pose.speed
    const trunk = -.60 + sit * .17 + wary * .07 + bob
    const head = -.92 + pose.weight('eat') * .32 + pose.weight('sniff') * .14 + sit * .045 + wary * .11 + bob
    const headX = .50 + lean * .09
    const relaxed = pose.weight('relax')
    const tail = Math.sin(pose.second * 4.2) * (.045 + .08 * pose.speed) * (1 - .6 * relaxed)
    const tailTip = [-1.22 + .20 * sit, trunk - .48 + wary * .28 + relaxed * .47 + tail]
    ctx.beginPath()
    ctx.moveTo(-.54, trunk - .02)
    ctx.bezierCurveTo(-.93, trunk + .13, -1.03, trunk - .16, tailTip[0]!, tailTip[1]!)
    ctx.lineCap = 'round'; ctx.strokeStyle = layers.outline; ctx.lineWidth = cat ? .175 : .145; ctx.stroke()
    ctx.strokeStyle = fur; ctx.lineWidth = cat ? .127 : .102; ctx.stroke()
    ellipse(ctx, tailTip[0]!, tailTip[1]!, .067, .076, shade, -.5)
    const phase = pose.stride * (pose.weight('retreat') > .4 ? -1 : 1)
    leg(ctx, -.41, trunk + .16, phase + Math.PI, pose.speed, false, shade)
    leg(ctx, .39, trunk + .13, phase, pose.speed, false, shade)
    ellipse(ctx, -.09, trunk, .69, .33 + sit * .055, layers.outline, -.05)
    ellipse(ctx, -.08, trunk - .012, .662, .307 + sit * .055, fur, -.05)
    ellipse(ctx, -.43, trunk + .035, .32, .294 + sit * .075, fur, -.10)
    ellipse(ctx, .35, trunk + .033, .25, .27, chest, -.27)
    if (cat) {
      const stripes = [[-.52, -.21], [-.30, -.26], [-.064, -.27], [.17, -.25]]
      for (const [px, py] of stripes) {
        const x = px!, y = trunk + py!
        shape(ctx, [[x - .066, y], [x + .057, y - .016], [x + .032, y + .134], [x + .012, y + .205]], shade)
      }
    }
    leg(ctx, -.37, trunk + .17, phase, pose.speed * (1 - sit), true, fur)
    leg(ctx, .39, trunk + .16, phase + Math.PI, pose.speed * (1 - sit), true, fur)
    if (sit > .36) ellipse(ctx, -.27, trunk + .195, .275, .235, fur, -.43)

    ctx.save()
    ctx.translate(headX, head)
    ctx.rotate(.13 * lean - .045 * wary)
    if (cat) {
      for (const side of [-1, 1]) {
        const x = side * .20
        shape(ctx, [[x - .143, -.13], [x + side * (.04 + .11 * wary), -.49 + .08 * wary], [x + .16, -.10]], layers.outline)
        shape(ctx, [[x - .126, -.13], [x + side * (.04 + .11 * wary), -.435 + .08 * wary], [x + .128, -.104]], fur)
        shape(ctx, [[x - .053, -.16], [x + side * (.043 + .10 * wary), -.363 + .08 * wary], [x + .075, -.165]], '#c6776d')
      }
    } else {
      ellipse(ctx, -.25, -.073, .14, .27, layers.outline, -.38)
      ellipse(ctx, -.25, -.076, .113, .237, shade, -.38)
      ellipse(ctx, .19, -.095, .10, .23, shade, .27)
    }
    ellipse(ctx, .018, .024, .37, .30, layers.outline)
    ellipse(ctx, .024, .020, .348, .277, fur)
    ellipse(ctx, .188, .135, .205, .145, chest, .17)
    ellipse(ctx, .093, .124, .145, .131, chest, .13)
    if (cat) {
      shape(ctx, [[-.17, -.216], [.10, -.23], [.038, -.119]], shade)
      shape(ctx, [[-.27, -.057], [-.13, -.083], [-.198, -.021]], shade)
      shape(ctx, [[-.286, .028], [-.17, .011], [-.218, .056]], shade)
    }
    const blink = (pose.second * .91 + .27) % 1
    const eye = (blink > .96 ? .018 : .066) * (1 - pose.weight('relax') * .64)
    ellipse(ctx, .029, -.044, .068, eye, layers.outline, -.18)
    ellipse(ctx, .253, -.04, .045, eye * .85, layers.outline, -.22)
    if (eye > .045) {
      ellipse(ctx, .052, -.065, .016, .02, '#fff6d5')
      ellipse(ctx, .266, -.06, .011, .016, '#fff6d5')
    }
    shape(ctx, [[.196, .083], [.306, .077], [.264, .129]], cat ? '#9e5a55' : layers.outline)
    line(ctx, [[.262, .124], [.259, .166], [.214, .173]], layers.outline, .014)
    if (cat) {
      line(ctx, [[.173, .122], [-.069, .087]], '#80654e', .013)
      line(ctx, [[.173, .145], [-.057, .176]], '#80654e', .013)
      line(ctx, [[.31, .117], [.487, .067]], '#80654e', .012)
      line(ctx, [[.31, .140], [.475, .164]], '#80654e', .012)
    }
    ctx.restore()
  }

  function person(ctx: Drawing, actor: ActionActor, pose: ActorState, screen: ScreenActor, target?: ScreenActor) {
    const low = pose.weight('crouch', 'reach', 'offer', 'pet', 'sit')
    const reaching = pose.weight('reach', 'offer', 'pet')
    const bob = pose.speed * Math.cos(pose.stride * 2) * .035
    const hip = -1.16 + low * .57 + bob
    const chest = hip - .62 + low * .11
    const fabric = actor.color ?? layers.fabric
    const stride = Math.sin(pose.stride) * pose.speed
    for (const sign of [-1, 1]) {
      const far = sign < 0
      const root: [number, number, number] = [sign * .11, hip + .058, 0]
      const swing = Math.max(0, sign * Math.cos(pose.stride)) * .22 * pose.speed * (1 - low)
      const foot: [number, number, number] = [sign * (.12 + .20 * low) + sign * stride * .36, -.075 - swing, 0]
      const knee = state.joint(root, foot, [1, 0, 0], .55, .51)
      line(ctx, [root, knee, foot], layers.outline, far ? .235 : .285)
      line(ctx, [root, knee, foot], far ? '#37423d' : layers.pants, far ? .190 : .243)
      ellipse(ctx, foot[0] + .077, foot[1] + .005, .160, .078, layers.outline)
      ellipse(ctx, foot[0] + .08, foot[1] - .005, .135, .055, layers.shoe)
      line(ctx, [[foot[0] - .028, foot[1] + .022], [foot[0] + .191, foot[1] + .026]], '#b49a7e', .018)
    }
    ctx.save()
    ctx.translate(low * .14, hip)
    ctx.rotate(.18 * low)
    round(ctx, -.255, -.72, .49, .78, .19, layers.outline)
    round(ctx, -.23, -.69, .441, .73, .165, fabric)
    line(ctx, [[-.199, -.11], [.141, -.108]], '#6a8a71', .018)
    ellipse(ctx, -.065, -.55, .161, .143, '#72927b', -.33)
    ctx.restore()
    const shoulder: [number, number, number] = [.09 + low * .12, chest + .07, 0]
    const near = target ? Math.max(.46, Math.min(.90, Math.abs(target.x - screen.x) / screen.scale - .84)) : .71
    const pet = pose.weight('pet')
    const hand: [number, number, number] = [.30 + reaching * (near - .30) + (1 - reaching) * stride * .18,
      chest + .61 - reaching * (.21 + .15 * pet - pet * Math.cos(pose.second * 8) * .05), 0]
    const elbow = state.joint(shoulder, hand, [-.2, 1, 0], .39, .40)
    line(ctx, [shoulder, elbow, hand], layers.outline, .207)
    line(ctx, [shoulder, elbow, hand], layers.skin, .165)
    const upper: number[] = [state.lerp(shoulder[0], elbow[0], .54), state.lerp(shoulder[1], elbow[1], .54)]
    line(ctx, [shoulder, upper], fabric, .210)
    ellipse(ctx, hand[0] + .054 * reaching, hand[1], .125, .087, layers.outline, -.21)
    ellipse(ctx, hand[0] + .06 * reaching, hand[1] - .01, .102, .064, layers.skin, -.21)

    ctx.save()
    ctx.translate(.079 + .20 * low, chest - .39)
    ctx.rotate(.14 * low + .13 * pose.weight('pet'))
    round(ctx, -.125, .16, .235, .23, .08, layers.skinShade)
    ellipse(ctx, .025, -.039, .281, .300, layers.outline, -.15)
    ellipse(ctx, .042, -.038, .251, .269, layers.skin, -.15)
    ellipse(ctx, -.064, -.153, .254, .211, layers.hair, -.27)
    ellipse(ctx, -.149, -.023, .113, .194, layers.hair, -.29)
    ellipse(ctx, -.220, -.169, .13, .147, layers.hair, -.32)
    line(ctx, [[-.105, -.286], [.018, -.279], [.106, -.237]], '#65473a', .018)
    ellipse(ctx, -.034, .022, .054, .077, layers.skinShade)
    ellipse(ctx, -.027, .026, .033, .046, layers.skin)
    ellipse(ctx, .269, -.011, .047, .048, layers.skin)
    const eye = ((pose.second * .8 + .31) % 1 > .97 ? .011 : .025)
    ellipse(ctx, .18, -.042, .024, eye, layers.outline)
    line(ctx, [[.139, -.096], [.204, -.100]], '#48342b', .018)
    line(ctx, [[.181, .103], [.227, .102], [.25, .085]], '#704437', .014)
    ellipse(ctx, .116, .060, .046, .018, '#bc725d', -.12)
    ctx.restore()
  }
  return { animal, person }
}
