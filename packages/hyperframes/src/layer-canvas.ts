import type { Composition, Layer, LayerGroup } from './layers'
import type { LayerPosition, LayerTimingOverride } from './layer-runtime'
import { canvasEffectActive, canvasEffectTransform, canvasItemVisible, canvasPaintUnits, canvasTimingFor } from './layer-canvas-geometry'
import { paintParticles } from './layer-particles'
import { findSceneCuts, sampleSceneTransition } from './scene-transitions'
import { layoutGeneratedText, paintGeneratedText, type GeneratedTextLayout } from './generated-text'
import { drawAction } from './action-scene/main'
import { drawMotion, planMotion } from './action-scene/motion-painter'
import { layerArt } from './layer-art-render'
import { drawFlatFigure } from './reference-art/flat-figure'
import { modelGeometry } from './reference-art/geometry'
import { modelWorld } from './reference-art/model-world'
import { paintingStudio } from './reference-art/painting'
import { referencePainter } from './reference-art/painter'
import { sampleSceneCamera } from './scene-camera'

export type LayerCanvasContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D
export type LayerCanvasSurface = HTMLCanvasElement | OffscreenCanvas
type Effect = Extract<Layer, { kind: 'effect' }>
type Text = Extract<Layer, { kind: 'text' }>
type LayerImages = { image(assetId: string): CanvasImageSource | undefined }
type Piece = { text: string; width: number; word: number; firstLetter: number }

export function activeLayerImageIds(scene: Composition, frame: number, timing?: LayerTimingOverride): string[] {
  const groups = new Map(scene.groups.map(group => [group.id, group]))
  return [...new Set(scene.layers.flatMap(layer => {
    if (layer.kind !== 'image' || !layer.assetId || !canvasItemVisible(layer, frame, timing)) return []
    const group = layer.groupId ? groups.get(layer.groupId) : undefined
    return group && !canvasItemVisible(group, frame, timing) ? [] : [layer.assetId]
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

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const graphemes = (text: string) => Array.from(graphemeSegmenter.segment(text), item => item.segment)

function wrap(text: string, max: number, measure: (text: string) => number): Piece[][] {
  const lines: Piece[][] = [[]]
  let width = 0, word = 0, letter = 0
  const trimEnd = () => {
    const line = lines.at(-1)!
    while (line.at(-1)?.word === -1) line.pop()
  }
  const newline = () => { trimEnd(); lines.push([]); width = 0 }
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
  trimEnd()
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

export function createLayerCanvasRenderer(
  context: LayerCanvasContext, scene: Composition, media: LayerImages, { transparent = false } = {},
) {
  const { width, height } = scene.output
  const unit = Math.min(width, height)
  const effects = scene.layers.filter((layer): layer is Effect => layer.kind === 'effect')
  const glows = effects.filter(effect => effect.effect === 'glow').reverse()
  const groups = new Map(scene.groups.map(group => [group.id, group]))
  const sceneCuts = findSceneCuts(scene)
  const illustration = referencePainter(drawFlatFigure, modelGeometry, modelWorld, paintingStudio)
  const textLayouts = new Map<string, { lines: Piece[][]; size: number }>()
  const fittedText = new Map<string, GeneratedTextLayout>()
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

  function progress(effect: Effect, frame: number, timing?: LayerTimingOverride) {
    const { start, end } = canvasTimingFor(effect, timing)
    return (frame - start) / Math.max(1, end - start - 1)
  }

  function transform(ctx: LayerCanvasContext, id: string, w: number, h: number, frame: number, timing?: LayerTimingOverride) {
    const effect = canvasEffectTransform(scene, id, frame, timing, w, h)
    const glow = glows.find(layer => layer.targetId === id && canvasEffectActive(scene, layer, frame, timing))
    if (glow) {
      const strength = Math.sin(Math.PI * progress(glow, frame, timing)) ** 2 * glow.intensity * glow.opacity
      ctx.shadowBlur = unit * .048 * strength
      ctx.shadowColor = 'rgba(72, 177, 255, ' + .9 * strength + ')'
    }
    for (const factor of effect.opacityFactors) ctx.globalAlpha *= factor
    if (effect.offset) ctx.translate(0, effect.offset)
    if (effect.scale !== 1) { ctx.translate(w / 2, h / 2); ctx.scale(effect.scale, effect.scale); ctx.translate(-w / 2, -h / 2) }
    if (effect.wipe < 1) { ctx.beginPath(); ctx.rect(0, 0, w * effect.wipe, h); ctx.clip() }
  }

  function fittedLayout(ctx: LayerCanvasContext, layer: Text, width: number, height: number) {
    let layout = fittedText.get(layer.id)
    if (!layout) {
      ctx.save()
      layout = layoutGeneratedText(layer, { width, height, unit }, (text, size) => {
        ctx.font = `${layer.weight} ${size}px "${layer.font}", sans-serif`
        const metrics = ctx.measureText(text)
        return {
          width: metrics.width,
          ascent: metrics.actualBoundingBoxAscent || size * .84,
          descent: metrics.actualBoundingBoxDescent || size * .18,
        }
      })
      ctx.restore()
      fittedText.set(layer.id, layout)
    }
    return layout
  }

  function drawText(ctx: LayerCanvasContext, layer: Text, w: number, h: number, frame: number, timing?: LayerTimingOverride) {
    const target = (name: Effect['effect']) => effects.filter(effect => effect.effect === name &&
      (effect.targetId === layer.id || (layer.groupId && effect.targetId === layer.groupId)) && canvasEffectActive(scene, effect, frame, timing)).at(-1)
    const rise = target('rise'), focus = target('focus')
    if (layer.textFit || (layer.subtitleAnimation && layer.subtitleAnimation !== 'none')) {
      const motion = (effect?: Effect) => effect && { progress: ease(progress(effect, frame, timing)), amount: effect.intensity * effect.opacity }
      paintGeneratedText(ctx, layer, fittedLayout(ctx, layer, w, h), w, h, { rise: motion(rise), focus: motion(focus) },
        { ...canvasTimingFor(layer, timing), frame, fps: scene.output.fps })
      return
    }
    const setFont = (size: number) => { ctx.font = `${layer.weight} ${size}px "${layer.font}", sans-serif` }
    let layout = textLayouts.get(layer.id)
    if (!layout) {
      const atSize = (size: number) => {
        setFont(size)
        return wrap(layer.text, w, value => ctx.measureText(value).width)
      }
      const fits = (lines: Piece[][], size: number) => lines.length * size * 1.08 <= h &&
        lines.every(line => line.reduce((total, piece) => total + piece.width, 0) <= w)
      let size = layer.size * unit
      let lines = atSize(size)
      if (!fits(lines, size)) {
        let low = 0
        let high = size
        for (let step = 0; step < 12; step++) {
          const middle = (low + high) / 2
          if (fits(atSize(middle), middle)) low = middle
          else high = middle
        }
        size = low
        lines = size > 0 ? atSize(size) : []
      }
      layout = { lines, size }
      textLayouts.set(layer.id, layout)
    }
    const { lines, size: fontSize } = layout
    if (!lines.length) return
    setFont(fontSize)
    ctx.textAlign = 'left'
    ctx.textBaseline = 'alphabetic'
    ctx.fillStyle = layer.color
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

  function drawLayer(ctx: LayerCanvasContext, layer: Layer, frame: number, motion: ReturnType<typeof planMotion>, timing?: LayerTimingOverride, position?: LayerPosition) {
    if (layer.kind === 'sound' || !canvasItemVisible(layer, frame, timing)) return
    ctx.save()
    if (layer.kind === 'effect') {
      if (layer.effect === 'particles') {
        const { start, end } = canvasTimingFor(layer, timing)
        ctx.translate(layer.x * width, layer.y * height)
        paintParticles(ctx, layer.width * width, layer.height * height, frame, start, end, scene.output.fps, layer.intensity * layer.opacity)
      } else if (layer.effect === 'grain' && layer.intensity * layer.opacity > 0) {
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
    if (layer.kind === 'motion') {
      ctx.globalAlpha *= layer.opacity
      transform(ctx, layer.id, width, height, frame, timing)
      drawMotion(ctx, layer, motion, width, height)
      ctx.restore()
      return
    }
    if (layer.kind === 'shape' && layer.link) {
      const points = layerArt.linkPoints(scene, layer, frame, timing, position, id => !!media.image(id))
      ctx.globalAlpha *= layer.opacity
      if (points) layerArt.drawLink(ctx, points, layer.color)
      ctx.restore()
      return
    }
    const w = layer.width * width, h = layer.height * height
    const x = position?.id === layer.id ? position.x : layer.x
    const y = position?.id === layer.id ? position.y : layer.y
    ctx.translate(x * width, y * height)
    ctx.globalAlpha *= layer.opacity
    if (layer.keyframes) {
      const animation = layerArt.sample(layer, frame, width, height, timing)
      ctx.globalAlpha *= animation.opacity
      ctx.translate(animation.dx + w / 2, animation.dy + h / 2)
      ctx.rotate(animation.angle)
      ctx.scale(animation.scale, animation.scale)
      ctx.translate(-w / 2, -h / 2)
      if (animation.reveal < 1) {
        ctx.beginPath()
        ctx.rect(0, 0, w * animation.reveal, h)
        ctx.clip()
      }
    }
    transform(ctx, layer.id, w, h, frame, timing)
    if (layer.kind === 'text') drawText(ctx, layer, w, h, frame, timing)
    else if (layer.kind === 'action') {
      const { start, end } = canvasTimingFor(layer, timing)
      drawAction(ctx, layer.visual, w, h, frame, start, end, scene.output.fps)
    } else if (layer.kind === 'image') {
      const image = layer.assetId && media.image(layer.assetId)
      if (image) fitImage(ctx, image, w, h, layer.fit)
    } else {
      ctx.fillStyle = layer.color
      if (layer.kind === 'shape' && (layer.figure || layer.model || layer.painting)) {
        const { start, end } = canvasTimingFor(layer, timing)
        illustration.draw(ctx, layer, w, h, frame, start, end, scene.output.fps)
      } else if (layer.kind === 'shape' && layer.drawing) {
        layerArt.drawVector(ctx, layer.drawing, layer.color, w, h)
      } else if (layer.kind === 'shape' && layer.shape === 'ellipse') {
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

  function drawGroup(group: LayerGroup, layers: Layer[], frame: number, motion: ReturnType<typeof planMotion>, timing?: LayerTimingOverride, position?: LayerPosition) {
    if (!canvasItemVisible(group, frame, timing)) return
    groupSurface ??= surface(width, height)
    groupSurface.clearRect(0, 0, width, height)
    const interval = canvasTimingFor(group, timing)
    for (const layer of layers) {
      const camera = sampleSceneCamera(group.camera, layer, frame, interval)
      if (camera) {
        groupSurface.save()
        groupSurface.transform(camera.scale, 0, 0, camera.scale, camera.x * width, camera.y * height)
      }
      drawLayer(groupSurface, layer, frame, motion, timing, position)
      if (camera) groupSurface.restore()
    }
    context.save()
    context.globalAlpha *= group.opacity
    const x = position?.id === group.id ? position.x : group.x
    const y = position?.id === group.id ? position.y : group.y
    context.translate(x * width, y * height)
    context.translate(width / 2, height / 2)
    context.scale(group.scale, group.scale)
    context.translate(-width / 2, -height / 2)
    transform(context, group.id, width, height, frame, timing)
    context.drawImage(groupSurface.canvas, 0, 0)
    context.restore()
  }

  return {
    textReviewIds() {
      return scene.layers.flatMap(layer => layer.kind === 'text' && layer.textFit && !layer.hidden && layer.opacity > 0 &&
        (!layer.groupId || !groups.get(layer.groupId)?.hidden) &&
        fittedLayout(context, layer, layer.width * width, layer.height * height).needsReview ? [layer.id] : [])
    },
    draw(frame: number, timing?: LayerTimingOverride, position?: LayerPosition) {
      context.save()
      context.setTransform(1, 0, 0, 1, 0, 0)
      context.globalAlpha = 1
      context.globalCompositeOperation = 'source-over'
      if (transparent) context.clearRect(0, 0, width, height)
      else {
        context.fillStyle = '#121310'
        context.fillRect(0, 0, width, height)
      }
      const motion = planMotion(scene, frame, timing, position)
      for (const unit of canvasPaintUnits(scene)) {
        if (unit.kind === 'layer') drawLayer(context, unit.layer, frame, motion, timing, position)
        else drawGroup(unit.group, unit.layers, frame, motion, timing, position)
      }
      const cut = sampleSceneTransition(timing ? findSceneCuts(scene, timing) : sceneCuts, frame)
      if (cut) {
        context.fillStyle = cut.color
        if (cut.style === 'wipe') {
          const covered = width * cut.coverage
          context.fillRect(cut.afterCut ? width - covered : 0, 0, covered, height)
        } else {
          context.globalAlpha = cut.coverage
          context.fillRect(0, 0, width, height)
        }
      }
      context.restore()
    },
    dispose() {
      illustration.dispose()
      textLayouts.clear()
      fittedText.clear()
      if (groupSurface) groupSurface.canvas.width = 0
      if (grain) grain.canvas.width = 0
      groupSurface = undefined
      grain = undefined
    },
  }
}
