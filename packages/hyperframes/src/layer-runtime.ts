import type { Composition, Layer } from './layers'
import type { SceneCut, sampleSceneTransition } from './scene-transitions'
import type { GeneratedTextLayout, TextMotion, layoutGeneratedText, paintGeneratedText } from './generated-text'
import type { drawAction } from './action-scene/main'
import type { paintParticles } from './layer-particles'
import type { drawMotion, planMotion } from './action-scene/motion-painter'
import type { layerArtRenderer } from './layer-art-render'
import type { sampleSceneCamera } from './scene-camera'
import type { referencePainter } from './reference-art/painter'

export type LayerTiming = Pick<Layer, 'id' | 'start' | 'end'>
export type LayerTimingOverride = LayerTiming | readonly LayerTiming[]
export type LayerPosition = Pick<Layer, 'id' | 'x' | 'y'>
interface LayerRuntimeVisuals {
  illustration?: ReturnType<typeof referencePainter>
  cuts: SceneCut[]
  sampleCut: typeof sampleSceneTransition
  layoutText: typeof layoutGeneratedText
  paintText: typeof paintGeneratedText
  paintParticles?: typeof paintParticles
  drawAction?: typeof drawAction
  drawMotion?: typeof drawMotion
  planMotion?: typeof planMotion
  art?: ReturnType<typeof layerArtRenderer>
  camera?: typeof sampleSceneCamera
}

// The isolated renderer embeds this function. Keep browser dependencies inside it.
export function mountComposition(root: HTMLElement, scene: Composition, images: Record<string, string>, visuals?: LayerRuntimeVisuals): { seek(frame: number, preview?: LayerTiming): void } {
  const nodes = new Map<string, HTMLElement>()
  const groupNodes = new Map<string, HTMLElement>()
  const cameraNodes = new Map<string, HTMLElement>()
  const effects = scene.layers.filter(layer => layer.kind === 'effect')
  const splitting = new Map<string, Set<'letters' | 'words'>>()
  const textTargets = new Map<string, string[]>()
  const effectCanvases = new Map<string, CanvasRenderingContext2D>()
  const actions = new Map<string, CanvasRenderingContext2D>()
  const artwork = new Map<string, CanvasRenderingContext2D>()
  const fittedText = new Map<string, { context: CanvasRenderingContext2D; layout?: GeneratedTextLayout }>()
  const stage = root.ownerDocument
  const width = scene.output.width
  const height = scene.output.height
  const baseSize = Math.min(width, height)
  root.replaceChildren()
  Object.assign(root.style, {
    width: width + 'px', height: height + 'px', position: 'relative', overflow: 'hidden', isolation: 'isolate', background: '#121310',
  })

  const length = (fraction: number, base: number) => fraction * base + 'px'
  const ease = (time: number) => {
    const progress = Math.max(0, Math.min(time, 1))
    return 1 - (1 - progress) ** 3
  }
  const piecewise = (time: number, keys: number[][]) => {
    let last = keys[0]!
    for (const key of keys.slice(1)) {
      if (time <= key[0]!) {
        const proportion = Math.max(0, (time - last[0]!) / (key[0]! - last[0]!))
        return last[1]! + (key[1]! - last[1]!) * proportion
      }
      last = key
    }
    return last[1]!
  }

  function parent(layer: Layer): HTMLElement {
    const group = scene.groups.find(item => item.id === layer.groupId)
    if (!group) return root
    const existing = groupNodes.get(group.id)
    if (existing) return existing
    const node = stage.createElement('div')
    node.dataset.group = group.id
    Object.assign(node.style, {
      position: 'absolute', inset: '0',
      transform: 'translate(' + length(group.x, width) + ',' + length(group.y, height) + ') scale(' + group.scale + ')',
      opacity: String(group.opacity), isolation: 'isolate',
      ...(group.camera && group.camera.move !== 'locked' && group.camera.amount > 0 && { overflow: 'hidden' }),
    })
    groupNodes.set(group.id, node)
    root.append(node)
    return node
  }

  for (const effect of effects) {
    if (effect.kind === 'effect' && effect.targetId && (effect.effect === 'rise' || effect.effect === 'focus')) {
      const targets = scene.layers.filter(layer => layer.kind === 'text' &&
        (layer.id === effect.targetId || layer.groupId === effect.targetId)).map(layer => layer.id)
      textTargets.set(effect.id, targets)
      for (const id of targets) {
        const modes = splitting.get(id) ?? new Set()
        modes.add(effect.effect === 'rise' ? 'letters' : 'words')
        splitting.set(id, modes)
      }
    }
  }

  for (const layer of scene.layers) {
    if (layer.kind === 'sound') continue
    if (layer.kind === 'effect') {
      if (layer.effect === 'grain' || layer.effect === 'particles') {
        const canvas = stage.createElement('canvas')
        const grain = layer.effect === 'grain'
        canvas.width = grain ? 144 : Math.ceil(layer.width * width)
        canvas.height = grain ? 144 : Math.ceil(layer.height * height)
        canvas.dataset.layer = layer.id
        const placement = grain
          ? { inset: '0', width: '100%', height: '100%', mixBlendMode: 'soft-light' }
          : { left: length(layer.x, width), top: length(layer.y, height), width: length(layer.width, width), height: length(layer.height, height) }
        Object.assign(canvas.style, { position: 'absolute', pointerEvents: 'none', ...placement })
        const container = parent(layer)
        container.append(canvas)
        nodes.set(layer.id, canvas)
        const context = canvas.getContext('2d')
        if (context) effectCanvases.set(layer.id, context)
      }
      continue
    }
    const node = stage.createElement(layer.kind === 'image' && layer.assetId && Object.hasOwn(images, layer.assetId) ? 'img' : 'div')
    node.dataset.layer = layer.id
    Object.assign(node.style, {
      position: 'absolute', boxSizing: 'border-box', left: length(layer.x, width), top: length(layer.y, height),
      width: length(layer.width, width), height: length(layer.height, height), opacity: String(layer.opacity),
    })
    switch (layer.kind) {
      case 'action':
      case 'motion': {
        const canvas = stage.createElement('canvas')
        if (layer.kind === 'motion') {
          Object.assign(node.style, { left: '0', top: '0', width: width + 'px', height: height + 'px' })
          canvas.width = 1
          canvas.height = 1
        } else {
          canvas.width = Math.ceil(layer.width * width)
          canvas.height = Math.ceil(layer.height * height)
        }
        canvas.style.width = '100%'
        canvas.style.height = '100%'
        const context = canvas.getContext('2d')
        if (context) actions.set(layer.id, context)
        node.append(canvas)
        break
      }
      case 'background':
        node.style.backgroundColor = layer.color
        break
      case 'shape':
        if (((layer.drawing || layer.link) && visuals?.art) || ((layer.figure || layer.model || layer.painting) && visuals?.illustration)) {
          const canvas = stage.createElement('canvas')
          const w = layer.link ? width : layer.width * width
          const h = layer.link ? height : layer.height * height
          canvas.width = Math.ceil(w)
          canvas.height = Math.ceil(h)
          Object.assign(node.style, { width: w + 'px', height: h + 'px', ...(layer.link ? { left: '0', top: '0' } : {}) })
          Object.assign(canvas.style, { display: 'block', width: '100%', height: '100%' })
          const context = canvas.getContext('2d')
          if (context) artwork.set(layer.id, context)
          if (context && layer.drawing) visuals.art?.drawVector(context, layer.drawing, layer.color, canvas.width, canvas.height)
          node.append(canvas)
        } else if (layer.shape === 'grid') {
          node.style.backgroundImage = 'linear-gradient(' + layer.color + ' 1px, transparent 1px),linear-gradient(90deg,' + layer.color + ' 1px, transparent 1px)'
          node.style.backgroundSize = length(.07, baseSize) + ' ' + length(.052, baseSize)
        } else if (layer.shape === 'shade') {
          node.style.backgroundImage = 'linear-gradient(transparent,' + layer.color + ')'
        } else {
          node.style.backgroundColor = layer.color
          if (layer.shape === 'ellipse') node.style.borderRadius = '50%'
          if (layer.shape === 'triangle') node.style.clipPath = 'polygon(50% 0, 100% 100%, 0 100%)'
        }
        break
      case 'image':
        if (node.tagName === 'IMG' && layer.assetId) {
          const image = node as HTMLImageElement
          image.src = images[layer.assetId]!
          image.alt = ''
          image.style.objectFit = layer.fit
        }
        break
      case 'text': {
        if ((layer.textFit || (layer.subtitleAnimation && layer.subtitleAnimation !== 'none')) && visuals) {
          const canvas = stage.createElement('canvas')
          canvas.width = Math.ceil(layer.width * width)
          canvas.height = Math.ceil(layer.height * height)
          const context = canvas.getContext('2d')
          if (context) {
            const item: { context: CanvasRenderingContext2D; layout?: GeneratedTextLayout } = { context }
            fittedText.set(layer.id, item)
            node.append(canvas)
            const font = `${layer.weight} ${layer.size * baseSize}px "${layer.font}"`
            void stage.fonts.load(font, layer.text).then(() => {
              item.layout = visuals.layoutText(layer, { width: layer.width * width, height: layer.height * height, unit: baseSize }, (text, size) => {
                context.font = `${layer.weight} ${size}px "${layer.font}", sans-serif`
                const metrics = context.measureText(text)
                return { width: metrics.width, ascent: metrics.actualBoundingBoxAscent || size * .84, descent: metrics.actualBoundingBoxDescent || size * .18 }
              })
              seek(lastFrame, lastPreview)
            }).catch(() => { throw new Error('A generated text font is unavailable.') })
            break
          }
        }
        Object.assign(node.style, {
          fontFamily: '"' + layer.font + '",sans-serif', fontWeight: String(layer.weight),
          fontSize: length(layer.size, baseSize), color: layer.color, textAlign: layer.align,
          lineHeight: '1.08', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
        })
        const modes = splitting.get(layer.id)
        if (!modes) node.textContent = layer.text
        else {
          for (const part of layer.text.split(/(\s+)/).filter(Boolean)) {
            if (!/\S/.test(part)) {
              node.append(stage.createTextNode(part))
              continue
            }
            const word = stage.createElement('span')
            word.style.display = 'inline-block'
            word.dataset.word = ''
            if (modes.has('letters')) {
              for (const letter of Array.from(part)) {
                const span = stage.createElement('span')
                span.style.display = 'inline-block'
                span.dataset.letter = ''
                span.textContent = letter
                word.append(span)
              }
            } else word.textContent = part
            node.append(word)
          }
        }
        break
      }
    }
    const group = scene.groups.find(item => item.id === layer.groupId)
    const container = parent(layer)
    if (group && visuals?.camera?.(group.camera, layer, group.start, group)) {
      const wrapper = stage.createElement('div')
      Object.assign(wrapper.style, { position: 'absolute', inset: '0', transformOrigin: '0 0' })
      wrapper.append(node)
      container.append(wrapper)
      cameraNodes.set(layer.id, wrapper)
    } else container.append(node)
    nodes.set(layer.id, node)
  }

  const cutOverlay = visuals?.cuts.some(cut => cut.transition) ? stage.createElement('div') : undefined
  if (cutOverlay) {
    cutOverlay.dataset.sceneTransition = ''
    Object.assign(cutOverlay.style, { position: 'absolute', inset: '0', pointerEvents: 'none' })
    root.append(cutOverlay)
  }

  let lastFrame = 0
  let lastPreview: LayerTiming | undefined
  function seek(frame: number, preview?: LayerTiming): void {
    lastFrame = frame
    lastPreview = preview
    const timing = (item: LayerTiming) => item.id === preview?.id ? preview : item
    const visible = (item: LayerTiming & { hidden: boolean }) => {
      const { start, end } = timing(item)
      return !item.hidden && frame >= start && frame < end
    }
    const motion = visuals?.planMotion?.(scene, frame, preview)
    for (const group of scene.groups) {
      const node = groupNodes.get(group.id)
      if (!node) continue
      node.style.display = visible(group) ? '' : 'none'
      node.style.transform = 'translate(' + length(group.x, width) + ',' + length(group.y, height) + ') scale(' + group.scale + ')'
      node.style.opacity = String(group.opacity)
      node.style.clipPath = ''
      node.style.filter = ''
    }
    for (const layer of scene.layers) {
      const node = nodes.get(layer.id)
      if (!node) continue
      node.style.display = visible(layer) ? '' : 'none'
      const wrapper = cameraNodes.get(layer.id)
      if (wrapper) {
        const group = scene.groups.find(item => item.id === layer.groupId)!
        const camera = visuals?.camera?.(group.camera, layer, frame, timing(group))
        wrapper.style.transform = camera ? 'translate(' + length(camera.x, width) + ',' + length(camera.y, height) + ') scale(' + camera.scale + ')' : ''
      }
      node.style.transform = ''
      node.style.opacity = String(layer.opacity)
      node.style.filter = ''
      node.style.clipPath = layer.kind === 'shape' && !layer.drawing && !layer.link && layer.shape === 'triangle' ? 'polygon(50% 0, 100% 100%, 0 100%)' : ''
      if (layer.kind === 'shape' && layer.link && visuals?.art) {
        const art = artwork.get(layer.id)
        if (art) {
          const link = visuals.art.linkPoints(scene, layer, frame, preview, undefined, id => Object.hasOwn(images, id))
          art.clearRect(0, 0, width, height)
          if (visible(layer) && link) {
            art.save()
            visuals.art.drawLink(art, link, layer.color)
            art.restore()
          }
        }
      } else if (layer.keyframes && visuals?.art) {
        const move = visuals.art.sample(layer, frame, width, height, preview)
        node.style.transform = 'translate(' + move.dx + 'px,' + move.dy + 'px) rotate(' + move.angle + 'rad) scale(' + move.scale + ')'
        node.style.opacity = String(layer.opacity * move.opacity)
        if (move.reveal < 1) node.style.clipPath = 'inset(0 ' + (100 - move.reveal * 100) + '% 0 0)'
      }
      if (layer.kind === 'action' && visible(layer)) {
        const group = layer.groupId ? scene.groups.find(item => item.id === layer.groupId) : undefined
        const ctx = actions.get(layer.id)
        if (ctx && (!group || visible(group))) {
          const { start, end } = timing(layer)
          visuals?.drawAction?.(ctx, layer.visual, ctx.canvas.width, ctx.canvas.height, frame, start, end, scene.output.fps)
        }
      }
      if (layer.kind === 'shape' && (layer.figure || layer.model || layer.painting) && visible(layer)) {
        const group = layer.groupId && scene.groups.find(item => item.id === layer.groupId)
        const ctx = artwork.get(layer.id)
        if (ctx && (!group || visible(group))) {
          const { start, end } = timing(layer)
          ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height)
          visuals?.illustration?.draw(ctx, layer, ctx.canvas.width, ctx.canvas.height, frame, start, end, scene.output.fps)
        }
      }
      if (layer.kind === 'motion') {
        const ctx = actions.get(layer.id)
        if (ctx && motion?.active.has(layer.id)) {
          if (ctx.canvas.width !== width || ctx.canvas.height !== height) {
            ctx.canvas.width = width
            ctx.canvas.height = height
          }
          ctx.clearRect(0, 0, width, height)
          visuals?.drawMotion?.(ctx, layer, motion, width, height)
        } else if (ctx && ctx.canvas.width !== 1) {
          ctx.canvas.width = 1
          ctx.canvas.height = 1
        }
      }
      if (splitting.has(layer.id)) for (const child of Array.from(node.querySelectorAll<HTMLElement>('[data-word],[data-letter]'))) {
        child.style.transform = ''
        child.style.opacity = ''
        child.style.filter = ''
      }
    }
    for (const effect of effects) {
      if (effect.kind !== 'effect' || !visible(effect)) continue
      if (effect.groupId) {
        const group = scene.groups.find(item => item.id === effect.groupId)
        if (group && !visible(group)) continue
      }
      const amount = effect.intensity * effect.opacity
      if (!amount) continue
      const { start, end } = timing(effect)
      if (effect.effect === 'particles') {
        const context = effectCanvases.get(effect.id)
        if (context) {
          context.clearRect(0, 0, context.canvas.width, context.canvas.height)
          context.canvas.style.opacity = '1'
          visuals?.paintParticles?.(context, context.canvas.width, context.canvas.height, frame, start, end, scene.output.fps, amount)
        }
        continue
      }
      const progress = (frame - start) / Math.max(1, end - start - 1)
      if (effect.effect === 'grain') {
        const context = effectCanvases.get(effect.id)
        if (!context) continue
        const pixels = context.createImageData(context.canvas.width, context.canvas.height)
        let seed = Math.imul(1 + Math.floor(frame / 2), 16777619)
        for (let i = 0; i < pixels.data.length; i += 4) {
          seed = Math.imul(seed, 1664525) + 1013904223 | 0
          const tone = seed >>> 24
          pixels.data[i] = tone
          pixels.data[i + 1] = tone
          pixels.data[i + 2] = tone
          pixels.data[i + 3] = 255
        }
        context.putImageData(pixels, 0, 0)
        context.canvas.style.opacity = String(amount * .38)
        continue
      }
      if (effect.effect === 'rise' || effect.effect === 'focus') {
        const selector = effect.effect === 'rise' ? '[data-letter]' : '[data-word]'
        for (const id of textTargets.get(effect.id) ?? []) {
          const children = nodes.get(id)?.querySelectorAll<HTMLElement>(selector)
          if (!children) continue
          children.forEach((child, index) => {
            const phase = ease((progress - .48 * index / Math.max(1, children.length)) / .52)
            child.style.opacity = String(1 - amount * (1 - phase))
            if (effect.effect === 'rise') child.style.transform = 'translateY(' + (1 - phase) * amount + 'em)'
            else child.style.filter = 'blur(' + (1 - phase) * 25 * amount + 'px)'
          })
        }
        continue
      }
      if (!effect.targetId) continue
      const node = nodes.get(effect.targetId) ?? groupNodes.get(effect.targetId)
      if (!node) continue
      switch (effect.effect) {
        case 'snap':
          node.style.transform += ' translateY(' + (1 - ease(progress)) * amount * 75 + 'px)'
          node.style.opacity = String(Number(node.style.opacity || 1) * (1 - (1 - ease(progress)) * amount))
          break
        case 'wipe':
          node.style.clipPath = 'inset(0 ' + (1 - ease(progress)) * amount * 100 + '% 0 0)'
          break
        case 'bounce': {
          const scale = piecewise(progress, [[0, .3], [.2, 1.1], [.4, .9], [.6, 1.03], [.8, .97], [1, 1]])
          node.style.transform += ' scale(' + (1 + (scale - 1) * amount) + ')'
          node.style.opacity = String(Number(node.style.opacity || 1) * (1 - (1 - ease(progress / .6)) * amount))
          break
        }
        case 'heartbeat': {
          const scale = piecewise(progress, [[0, 1], [.14, 1.3], [.28, 1], [.42, 1.3], [.7, 1], [1, 1]])
          node.style.transform += ' scale(' + (1 + (scale - 1) * amount) + ')'
          break
        }
        case 'glow': {
          const strength = Math.sin(Math.PI * progress) ** 2 * amount
          const blur = Math.min(width, height) * .048 * strength
          node.style.filter = 'drop-shadow(0 0 ' + blur + 'px rgba(72,177,255,' + .9 * strength + '))'
          break
        }
      }
    }
    if (cutOverlay && visuals) {
      const cut = visuals.sampleCut(visuals.cuts, frame)
      cutOverlay.style.display = cut ? '' : 'none'
      if (cut) {
        cutOverlay.style.backgroundColor = cut.color
        cutOverlay.style.opacity = String(cut.style === 'wipe' ? 1 : cut.coverage)
        const inset = `${(1 - cut.coverage) * 100}%`
        cutOverlay.style.clipPath = cut.style === 'wipe' ? `inset(0 ${cut.afterCut ? 0 : inset} 0 ${cut.afterCut ? inset : 0})` : ''
      }
    }
    if (fittedText.size && visuals) {
      for (const layer of scene.layers) {
        if (layer.kind !== 'text' || !visible(layer)) continue
        const item = fittedText.get(layer.id)
        if (!item?.layout) continue
        const motion = (name: 'rise' | 'focus'): TextMotion | undefined => {
          const effect = effects.filter(candidate => candidate.effect === name && visible(candidate) &&
            (candidate.targetId === layer.id || (layer.groupId && candidate.targetId === layer.groupId)) &&
            (!candidate.groupId || scene.groups.some(group => group.id === candidate.groupId && visible(group)))).at(-1)
          if (!effect) return undefined
          const { start, end } = timing(effect)
          return { progress: ease((frame - start) / Math.max(1, end - start - 1)), amount: effect.intensity * effect.opacity }
        }
        item.context.clearRect(0, 0, item.context.canvas.width, item.context.canvas.height)
        visuals.paintText(item.context, layer, item.layout, layer.width * width, layer.height * height,
          { rise: motion('rise'), focus: motion('focus') }, { ...timing(layer), frame, fps: scene.output.fps })
      }
    }
  }

  seek(0)
  return { seek }
}
