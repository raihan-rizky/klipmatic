import type { VectorPath } from './layer-art'
import type { Composition, Layer, ShapeLayer } from './layers'
import type { LayerPosition, LayerTimingOverride } from './layer-runtime'

export interface ArtBounds { x: number; y: number; width: number; height: number }
export interface ArtTransform { dx: number; dy: number; scale: number; angle: number; opacity: number; reveal: number }
type Point = { x: number; y: number }
type ArtContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

// Keep drawing and sampling dependencies inside the factory so the isolated HTML
// bundle can use the same functions as the editor and browser export.
export function layerArtRenderer() {
  const identity: ArtTransform = { dx: 0, dy: 0, scale: 1, angle: 0, opacity: 1, reveal: 1 }

  function interval(item: { id: string; start: number; end: number }, overrides?: LayerTimingOverride) {
    if (!overrides) return item
    if ('id' in overrides) return overrides.id === item.id ? overrides : item
    return overrides.find(range => range.id === item.id) ?? item
  }

  function sample(layer: Layer, frame: number, width: number, height: number, timing?: LayerTimingOverride): ArtTransform {
    const keys = layer.keyframes
    if (!keys) return identity
    const { start, end } = interval(layer, timing)
    const at = Math.min(100, Math.max(0, (frame - start) * 100 / Math.max(1, end - start - 1)))
    const index = Math.max(1, keys.findIndex(key => key[0] >= at))
    const from = keys[index - 1]!, to = keys[index]!
    const t = (at - from[0]) / (to[0] - from[0])
    const phase = layer.easing === 'step' ? (t < 1 ? 0 : 1)
      : layer.easing === 'smooth' ? t * t * (3 - 2 * t) : layer.easing === 'ease-out' ? 1 - (1 - t) ** 3 : t
    const lerp = (i: 1 | 2 | 3 | 4 | 5 | 6) => from[i] + (to[i] - from[i]) * phase
    return { dx: width * lerp(1), dy: height * lerp(2), scale: lerp(3),
      angle: lerp(4) * Math.PI / 180, opacity: lerp(5), reveal: lerp(6) }
  }

  function trace(ctx: ArtContext, path: VectorPath, x: number, y: number) {
    ctx.beginPath()
    for (const cmd of path.commands) {
      switch (cmd[0]) {
        case 'M': ctx.moveTo(cmd[1] * x, cmd[2] * y); break
        case 'L': ctx.lineTo(cmd[1] * x, cmd[2] * y); break
        case 'Q': ctx.quadraticCurveTo(cmd[1] * x, cmd[2] * y, cmd[3] * x, cmd[4] * y); break
        case 'C': ctx.bezierCurveTo(cmd[1] * x, cmd[2] * y, cmd[3] * x, cmd[4] * y, cmd[5] * x, cmd[6] * y); break
        case 'Z': ctx.closePath(); break
      }
    }
  }

  function drawVector(ctx: ArtContext, paths: readonly VectorPath[], color: string, width: number, height: number) {
    const unit = Math.min(width, height)
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    for (const path of paths) {
      trace(ctx, path, width, height)
      if (path.stroke > 0) {
        ctx.strokeStyle = path.color ?? color
        ctx.lineWidth = unit * path.stroke
        ctx.stroke()
      } else {
        ctx.fillStyle = path.color ?? color
        ctx.fill('evenodd')
      }
    }
  }

  function linkPoints(scene: Composition, layer: ShapeLayer, frame: number, timing?: LayerTimingOverride,
    position?: LayerPosition, hasImage?: (id: string) => boolean) {
    if (!layer.link) return null
    const { width, height } = scene.output
    const endpoint = (id: string) => {
      const target = scene.layers.find(item => item.id === id)
      if (!target || target.groupId !== layer.groupId || target.hidden || target.opacity <= 0 ||
          (target.kind === 'shape' && target.link) || target.kind === 'effect' || target.kind === 'sound' ||
          (target.kind === 'image' && (!target.assetId || (hasImage && !hasImage(target.assetId))))) return null
      const active = interval(target, timing)
      if (frame < active.start || frame >= active.end) return null
      const move = sample(target, frame, width, height, timing)
      if (move.opacity <= 0 || move.reveal <= 0) return null
      const base = position?.id === target.id ? position : target
      return { x: (base.x + target.width / 2) * width + move.dx, y: (base.y + target.height / 2) * height + move.dy }
    }
    const from = endpoint(layer.link.from), to = endpoint(layer.link.to)
    if (!from || !to) return null
    const edit = position?.id === layer.id ? position : layer
    const move = sample(layer, frame, width, height, timing)
    const middle = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }
    const transform = (point: Point) => {
      const x = (point.x - middle.x) * layer.width * move.scale
      const y = (point.y - middle.y) * layer.height * move.scale
      const sin = Math.sin(move.angle), cos = Math.cos(move.angle)
      return { x: middle.x + x * cos - y * sin + edit.x * width + move.dx,
        y: middle.y + x * sin + y * cos + edit.y * height + move.dy }
    }
    const a = transform(from), b = transform(to)
    const unit = Math.min(width, height)
    if (layer.link.style === 'measure') {
      a.y = b.y = Math.min(height * .65, Math.max(a.y, b.y) + .05 * unit)
    }
    b.x = a.x + (b.x - a.x) * move.reveal
    b.y = a.y + (b.y - a.y) * move.reveal
    return move.opacity > 0 && move.reveal > 0 ? { a, b, unit, opacity: move.opacity, style: layer.link.style } : null
  }

  function linkBounds(link: NonNullable<ReturnType<typeof linkPoints>>): ArtBounds {
    const cap = link.unit * .018
    return { x: Math.min(link.a.x, link.b.x) - cap, y: Math.min(link.a.y, link.b.y) - cap,
      width: Math.abs(link.b.x - link.a.x) + 2 * cap, height: Math.abs(link.b.y - link.a.y) + 2 * cap +
        (link.style === 'curve' ? link.unit * .11 : 0) }
  }

  function drawLink(ctx: ArtContext, link: NonNullable<ReturnType<typeof linkPoints>>, color: string) {
    const { a, b, unit, style } = link
    ctx.lineWidth = Math.max(1, unit * .003)
    ctx.lineCap = 'round'
    ctx.strokeStyle = color
    ctx.globalAlpha *= link.opacity
    ctx.beginPath()
    ctx.moveTo(a.x, a.y)
    if (style === 'curve') ctx.quadraticCurveTo((a.x + b.x) / 2, Math.max(a.y, b.y) + .1 * unit, b.x, b.y)
    else ctx.lineTo(b.x, b.y)
    if (style === 'measure') {
      const cap = unit * .012
      for (const point of [a, b]) {
        ctx.moveTo(point.x, point.y - cap)
        ctx.lineTo(point.x, point.y + cap)
      }
    }
    if (style === 'arrow') {
      const angle = Math.atan2(b.y - a.y, b.x - a.x)
      const size = Math.min(unit * .019, Math.hypot(b.x - a.x, b.y - a.y) / 3)
      for (const side of [-.5, .5]) {
        ctx.moveTo(b.x, b.y)
        ctx.lineTo(b.x - size * Math.cos(angle + side), b.y - size * Math.sin(angle + side))
      }
    }
    ctx.stroke()
  }

  return { sample, drawVector, linkPoints, linkBounds, drawLink }
}

export const layerArt = layerArtRenderer()

// Selection uses the rotated rectangle enclosing the painted content.
export function transformArtBounds(box: ArtBounds, width: number, height: number, motion: ArtTransform): ArtBounds {
  const cx = width / 2, cy = height / 2
  const cos = Math.cos(motion.angle) * motion.scale, sin = Math.sin(motion.angle) * motion.scale
  const xp = [], yp = []
  for (const x of [box.x, box.x + box.width]) {
    for (const y of [box.y, box.y + box.height]) {
      xp.push(cx + (x - cx) * cos - (y - cy) * sin + motion.dx)
      yp.push(cy + (x - cx) * sin + (y - cy) * cos + motion.dy)
    }
  }
  return { x: Math.min(...xp), y: Math.min(...yp), width: Math.max(...xp) - Math.min(...xp), height: Math.max(...yp) - Math.min(...yp) }
}
