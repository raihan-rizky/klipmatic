import type { Composition, Layer, LayerGroup } from './layers'
import type { LayerTiming } from './layer-runtime'

export type LayerCanvasContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D
export type LayerCanvasSurface = HTMLCanvasElement | OffscreenCanvas
type Effect = Extract<Layer, { kind: 'effect' }>
type Text = Extract<Layer, { kind: 'text' }>
type LayerImages = { image(assetId: string): CanvasImageSource | undefined }
type Piece = { text: string; width: number; word: number; firstLetter: number }

function interval(item: LayerTiming, timing?: LayerTiming) {
  return timing?.id === item.id ? timing : item
}

function visible(item: LayerTiming & { hidden: boolean }, frame: number, timing?: LayerTiming) {
  const { start, end } = interval(item, timing)
  return !item.hidden && start <= frame && frame < end
}

export function activeLayerImageIds(scene: Composition, frame: number, timing?: LayerTiming): string[] {
  const groups = new Map(scene.groups.map(group => [group.id, group]))
  return [...new Set(scene.layers.flatMap(layer => {
    if (layer.kind !== 'image' || !layer.assetId || !visible(layer, frame, timing)) return []
    const group = layer.groupId ? groups.get(layer.groupId) : undefined
    return group && !visible(group, frame, timing) ? [] : [layer.assetId]
  }))]
}

export function layerCanvasContext(canvas: LayerCanvasSurface): LayerCanvasContext {
  const context = canvas.getContext('2d') as LayerCanvasContext | null
  if (!context) throw new Error('Canvas drawing is unavailable on this device.')
  return context
}

function ease(time: number) {
  return 1 - (1 - Math.max(0, Math.min(time, 1))) ** 3
}

function interpolate(time: number, keys: readonly (readonly [number, number])[]) {
  const index = keys.findIndex(([position]) => time <= position)
  if (index <= 0) return index === 0 ? keys[0]![1] : keys.at(-1)![1]
  const [start, from] = keys[index - 1]!
  const [end, to] = keys[index]!
  return from + (to - from) * (time - start) / (end - start)
}

const bounce = [[0, .3], [.2, 1.1], [.4, .9], [.6, 1.03], [.8, .97], [1, 1]] as const
const heartbeat = [[0, 1], [.14, 1.3], [.28, 1], [.42, 1.3], [.7, 1], [1, 1]] as const
const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const graphemes = (text: string) => Array.from(graphemeSegmenter.segment(text), item => item.segment)

function wrap(text: string, max: number, measure: (text: string) => number): Piece[][] {
  const lines: Piece[][] = [[]]
  let width = 0, word = 0, letter = 0
  const newline = () => { lines.push([]); width = 0 }
  const add = (value: string, wordIndex: number, firstLetter: number) => {
    const size = measure(value)
    if (width && width + size > max && /\S/u.test(value)) newline()
    lines.at(-1)!.push({ text: value, width: size, word: wordIndex, firstLetter })
    width += size
  }
  for (const token of text.split(/(\r\n|\r|\n|[^\S\r\n]+)/u).filter(Boolean)) {
    if (/^[\r\n]/u.test(token)) { newline(); continue }
    if (!/\S/u.test(token)) { add(token, -1, -1); continue }
    const pieces = graphemes(token)
    if (measure(token) > max) {
      for (const piece of pieces) add(piece, word, letter++)
    } else {
      add(token, word, letter)
      letter += pieces.length
    }
    word++
  }
  return lines
}

function fitImage(ctx: LayerCanvasContext, image: CanvasImageSource, width: number, height: number, fit: 'cover' | 'contain') {
  const source = image as { width: number; height: number; naturalWidth?: number; naturalHeight?: number }
  const w = source.naturalWidth ?? source.width, h = source.naturalHeight ?? source.height
  if (!w || !h) return
  const scale = (fit === 'cover' ? Math.max : Math.min)(width / w, height / h)
  ctx.beginPath()
  ctx.rect(0, 0, width, height)
  ctx.clip()
  ctx.drawImage(image, (width - w * scale) / 2, (height - h * scale) / 2, w * scale, h * scale)
}

export function createLayerCanvasRenderer(context: LayerCanvasContext, scene: Composition, media: LayerImages) {
  const { width, height } = scene.output
  const unit = Math.min(width, height)
  const effects = scene.layers.filter((layer): layer is Effect => layer.kind === 'effect')
  const groups = new Map(scene.groups.map(group => [group.id, group]))
  const textLayouts = new Map<string, Piece[][]>()
  let groupSurface: LayerCanvasContext | undefined
  let grain: LayerCanvasContext | undefined
  let grainFrame = -1

  function surface(w: number, h: number) {
    const canvas = 'ownerDocument' in context.canvas
      ? context.canvas.ownerDocument.createElement('canvas') : new OffscreenCanvas(w, h)
    canvas.width = w
    canvas.height = h
    return layerCanvasContext(canvas)
  }

  function active(effect: Effect, frame: number, timing?: LayerTiming) {
    const group = effect.groupId ? groups.get(effect.groupId) : undefined
    return visible(effect, frame, timing) && (!group || visible(group, frame, timing)) && effect.opacity * effect.intensity > 0
  }

  function progress(effect: Effect, frame: number, timing?: LayerTiming) {
    const { start, end } = interval(effect, timing)
    return (frame - start) / Math.max(1, end - start - 1)
  }

  function transform(ctx: LayerCanvasContext, id: string, w: number, h: number, frame: number, timing?: LayerTiming) {
    let offset = 0, scale = 1, wipe = 1
    for (const effect of effects) {
      if (effect.targetId !== id || !active(effect, frame, timing)) continue
      const p = progress(effect, frame, timing), amount = effect.intensity * effect.opacity
      if (effect.effect === 'snap') { offset = (1 - ease(p)) * amount * 75; ctx.globalAlpha *= 1 - (1 - ease(p)) * amount }
      if (effect.effect === 'wipe') wipe = 1 - (1 - ease(p)) * amount
      if (effect.effect === 'bounce') { scale *= 1 + (interpolate(p, bounce) - 1) * amount; ctx.globalAlpha *= 1 - (1 - ease(p / .6)) * amount }
      if (effect.effect === 'heartbeat') scale *= 1 + (interpolate(p, heartbeat) - 1) * amount
    }
    if (offset) ctx.translate(0, offset)
    if (scale !== 1) { ctx.translate(w / 2, h / 2); ctx.scale(scale, scale); ctx.translate(-w / 2, -h / 2) }
    if (wipe < 1) { ctx.beginPath(); ctx.rect(0, 0, w * wipe, h); ctx.clip() }
  }

  function drawText(ctx: LayerCanvasContext, layer: Text, w: number, frame: number, timing?: LayerTiming) {
    const fontSize = layer.size * unit
    ctx.font = `${layer.weight} ${fontSize}px "${layer.font}", sans-serif`
    ctx.textAlign = 'left'
    ctx.textBaseline = 'alphabetic'
    ctx.fillStyle = layer.color
    let lines = textLayouts.get(layer.id)
    if (!lines) {
      lines = wrap(layer.text, w, value => ctx.measureText(value).width)
      textLayouts.set(layer.id, lines)
    }
    const target = (name: Effect['effect']) => effects.filter(effect => effect.effect === name &&
      (effect.targetId === layer.id || (layer.groupId && effect.targetId === layer.groupId)) && active(effect, frame, timing)).at(-1)
    const rise = target('rise'), focus = target('focus')
    const wordCount = lines.flat().reduce((max, piece) => Math.max(max, piece.word + 1), 1)
    const letterCount = lines.flat().reduce((max, piece) => Math.max(max, piece.firstLetter + graphemes(piece.text).length), 1)
    const phase = (effect: Effect, i: number, total: number) => ease((progress(effect, frame, timing) - .48 * i / total) / .52)
    lines.forEach((line, row) => {
      const used = line.reduce((sum, piece) => sum + piece.width, 0)
      let x = layer.align === 'right' ? w - used : layer.align === 'center' ? (w - used) / 2 : 0
      const y = fontSize * (.84 + row * 1.08)
      if (!rise && !focus) { ctx.fillText(line.map(piece => piece.text).join(''), x, y); return }
      for (const piece of line) {
        if (piece.word >= 0) {
          ctx.save()
          if (focus) {
            const blur = (1 - phase(focus, piece.word, wordCount)) * focus.intensity * focus.opacity
            ctx.globalAlpha *= 1 - blur
            if (blur && 'filter' in ctx) ctx.filter = `blur(${25 * blur}px)`
          }
          if (rise) {
            let left = x
            graphemes(piece.text).forEach((letter, index) => {
              const lift = (1 - phase(rise, piece.firstLetter + index, letterCount)) * rise.intensity * rise.opacity
              ctx.save()
              ctx.globalAlpha *= 1 - lift
              ctx.fillText(letter, left, y + fontSize * lift)
              ctx.restore()
              left += ctx.measureText(letter).width
            })
          } else ctx.fillText(piece.text, x, y)
          ctx.restore()
        }
        x += piece.width
      }
    })
  }

  function drawLayer(ctx: LayerCanvasContext, layer: Layer, frame: number, timing?: LayerTiming) {
    if (!visible(layer, frame, timing)) return
    ctx.save()
    if (layer.kind === 'effect') {
      if (layer.effect === 'grain' && layer.intensity * layer.opacity > 0) {
        grain ??= surface(144, 144)
        const sample = Math.floor(frame / 2)
        if (sample !== grainFrame) {
          const pixels = grain.createImageData(144, 144)
          let seed = Math.imul(1 + sample, 16777619)
          for (let i = 0; i < pixels.data.length; i += 4) {
            seed = Math.imul(seed, 1664525) + 1013904223 | 0
            pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = seed >>> 24
            pixels.data[i + 3] = 255
          }
          grain.putImageData(pixels, 0, 0)
          grainFrame = sample
        }
        ctx.globalCompositeOperation = 'soft-light'
        ctx.globalAlpha *= layer.intensity * layer.opacity * .38
        ctx.drawImage(grain.canvas, 0, 0, width, height)
      }
      ctx.restore()
      return
    }
    const w = layer.width * width, h = layer.height * height
    ctx.translate(layer.x * width, layer.y * height)
    ctx.globalAlpha *= layer.opacity
    transform(ctx, layer.id, w, h, frame, timing)
    if (layer.kind === 'text') drawText(ctx, layer, w, frame, timing)
    else if (layer.kind === 'image') {
      const image = layer.assetId && media.image(layer.assetId)
      if (image) fitImage(ctx, image, w, h, layer.fit)
    } else {
      ctx.fillStyle = layer.color
      if (layer.kind === 'shape' && layer.shape === 'ellipse') {
        ctx.beginPath(); ctx.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, Math.PI * 2); ctx.fill()
      } else if (layer.kind === 'shape' && layer.shape === 'triangle') {
        ctx.beginPath(); ctx.moveTo(w / 2, 0); ctx.lineTo(w, h); ctx.lineTo(0, h); ctx.fill()
      } else if (layer.kind === 'shape' && layer.shape === 'grid') {
        for (let y = 0; y < h; y += .052 * unit) ctx.fillRect(0, y, w, 1)
        for (let x = 0; x < w; x += .07 * unit) ctx.fillRect(x, 0, 1, h)
      } else if (layer.kind === 'shape' && layer.shape === 'shade') {
        const ramp = ctx.createLinearGradient(0, 0, 0, h)
        ramp.addColorStop(0, 'transparent'); ramp.addColorStop(1, layer.color)
        ctx.fillStyle = ramp; ctx.fillRect(0, 0, w, h)
      } else ctx.fillRect(0, 0, w, h)
    }
    ctx.restore()
  }

  function drawGroup(group: LayerGroup, frame: number, timing?: LayerTiming) {
    if (!visible(group, frame, timing)) return
    groupSurface ??= surface(width, height)
    groupSurface.clearRect(0, 0, width, height)
    for (const layer of scene.layers) if (layer.groupId === group.id) drawLayer(groupSurface, layer, frame, timing)
    context.save()
    context.globalAlpha *= group.opacity
    context.translate(group.x * width, group.y * height)
    context.translate(width / 2, height / 2)
    context.scale(group.scale, group.scale)
    context.translate(-width / 2, -height / 2)
    transform(context, group.id, width, height, frame, timing)
    context.drawImage(groupSurface.canvas, 0, 0)
    context.restore()
  }

  return {
    draw(frame: number, timing?: LayerTiming) {
      context.save()
      context.setTransform(1, 0, 0, 1, 0, 0)
      context.globalAlpha = 1
      context.globalCompositeOperation = 'source-over'
      context.fillStyle = '#121310'
      context.fillRect(0, 0, width, height)
      const painted = new Set<string>()
      for (const layer of scene.layers) {
        const group = layer.groupId && groups.get(layer.groupId)
        if (!group) drawLayer(context, layer, frame, timing)
        else if ((layer.kind !== 'effect' || layer.effect === 'grain') && !painted.has(group.id)) {
          painted.add(group.id); drawGroup(group, frame, timing)
        }
      }
      context.restore()
    },
    dispose() {
      textLayouts.clear()
      if (groupSurface) groupSurface.canvas.width = 0
      if (grain) grain.canvas.width = 0
      groupSurface = undefined
      grain = undefined
    },
  }
}
