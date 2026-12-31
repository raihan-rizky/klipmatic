import type { ClipStyle, ClipVideoFrameId } from './clipStyle'

export type ClipCanvas = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

export interface ClipAperture {
  x: number
  y: number
  width: number
  height: number
}

export interface ClipTextBand {
  top: number
  bottom: number
}

export interface ClipStyleFrame {
  style: ClipStyle
  time: number
  zoom: number
  frameMotion: number
  grainPhase: number
  hook: { opacity: number; reveal: number; offset: number }
  speaker: { reveal: number }
  words: ReadonlyMap<number, { reveal: number; emphasis: number }>
  beat?: { index: number; elapsed: number; phase: number }
}

export const CLIP_STYLE_SANS = '"Klipmatic Clip Inter", Arial, sans-serif'
export const CLIP_STYLE_SERIF = '"Klipmatic Clip Playfair", Georgia, serif'

export function clipStyleAperture(frameId: ClipVideoFrameId, width: number, height: number): ClipAperture {
  if (frameId === 'device-browser' || frameId === 'device-phone') {
    const phone = frameId === 'device-phone'
    const aspect = phone ? 9 / 16 : 16 / 10
    const screenWidth = Math.min(width * (phone ? 0.72 : 0.83), height * 0.74 * aspect)
    const screenHeight = screenWidth / aspect
    return { x: (width - screenWidth) / 2, y: (height - screenHeight) / 2, width: screenWidth, height: screenHeight }
  }
  if (frameId === 'sketched') {
    return { x: width * 0.075, y: height * 0.075, width: width * 0.85, height: height * 0.85 }
  }
  return { x: 0, y: 0, width, height }
}

export function containInAperture(aperture: ClipAperture, width: number, height: number): ClipAperture {
  const scale = Math.min(aperture.width / width, aperture.height / height)
  const fittedWidth = width * scale
  const fittedHeight = height * scale
  return {
    x: aperture.x + (aperture.width - fittedWidth) / 2,
    y: aperture.y + (aperture.height - fittedHeight) / 2,
    width: fittedWidth,
    height: fittedHeight,
  }
}

export function clipStyleTimecode(time: number, fps: number): string {
  const frames = Math.max(0, Math.floor(time * fps + 0.00001))
  const seconds = Math.floor(frames / fps)
  return [Math.floor(seconds / 60), seconds % 60, frames % fps]
    .map(value => String(value).padStart(2, '0')).join(':')
}

export function isInsetFrame(frameId: ClipVideoFrameId): boolean {
  return frameId !== 'full' && frameId !== 'camcorder'
}

export function isDeviceFrame(frameId: ClipVideoFrameId): boolean {
  return frameId === 'device-browser' || frameId === 'device-phone'
}

export function roundFramePath(context: ClipCanvas, box: ClipAperture, radius: number): void {
  context.beginPath()
  context.roundRect(box.x, box.y, box.width, box.height, radius)
}

export function drawClipFrameChrome(
  context: ClipCanvas,
  box: ClipAperture,
  frame: ClipStyleFrame,
  width: number,
  height: number,
  fps: number,
): void {
  const { frameId } = frame.style
  if (frameId === 'full') return
  const unit = Math.min(width, height)
  context.save()
  if (isDeviceFrame(frameId)) {
    const bezel = unit * 0.012
    const toolbar = frameId === 'device-browser' ? unit * 0.038 : 0
    const shell = { x: box.x - bezel, y: box.y - bezel - toolbar, width: box.width + bezel * 2, height: box.height + bezel * 2 + toolbar }
    roundFramePath(context, shell, unit * 0.032)
    context.strokeStyle = '#34424B'
    context.lineWidth = bezel * 1.3
    context.stroke()
    if (toolbar) {
      roundFramePath(context, { x: shell.x, y: shell.y, width: shell.width, height: toolbar + bezel * 0.6 }, unit * 0.014)
      context.fillStyle = '#252E36'
      context.fill()
      for (let index = 0; index < 3; index += 1) {
        context.beginPath()
        context.arc(shell.x + unit * (0.018 + index * 0.014), shell.y + toolbar / 2, unit * 0.0032, 0, Math.PI * 2)
        context.fillStyle = '#A5ADB0'
        context.fill()
      }
    } else {
      roundFramePath(context, { x: width / 2 - box.width * 0.11, y: box.y + bezel * 0.47, width: box.width * 0.22, height: bezel * 1.2 }, bezel)
      context.fillStyle = '#10161B'
      context.fill()
    }
  } else if (frameId === 'sketched') {
    const edge = unit * 0.012
    const wobble = unit * 0.006 * frame.frameMotion
    const left = box.x - edge
    const right = box.x + box.width + edge
    const top = box.y - edge
    const bottom = box.y + box.height + edge
    context.strokeStyle = '#F9EED3'
    context.lineWidth = unit * 0.004
    context.lineJoin = 'round'
    context.beginPath()
    context.moveTo(left, top + edge)
    context.quadraticCurveTo(box.x + box.width * 0.42, top + wobble, right, top)
    context.quadraticCurveTo(right - wobble, box.y + box.height * 0.56, right - edge * 0.4, bottom)
    context.quadraticCurveTo(box.x + box.width * 0.48, bottom - wobble, left, bottom + edge * 0.25)
    context.quadraticCurveTo(left + wobble, box.y + box.height * 0.42, left, top + edge)
    context.stroke()
    context.strokeStyle = '#D7F18B'
    context.beginPath()
    context.moveTo(right - edge * 2.9, top - edge * 1.4)
    context.lineTo(right + edge * 0.4, top - edge * 1.55 + wobble)
    context.lineTo(right + edge * 1.35, top + edge * 1.8)
    context.stroke()
  } else {
    const x = width * 0.055
    const y = height * 0.055
    const corner = unit * 0.055
    context.strokeStyle = '#FFFFFFDC'
    context.lineWidth = unit * 0.003
    context.shadowColor = '#00000090'
    context.shadowBlur = unit * 0.008
    for (const [horizontal, vertical] of [[1, 1], [-1, 1], [1, -1], [-1, -1]] as const) {
      const left = horizontal === 1 ? x : width - x
      const top = vertical === 1 ? y : height - y
      context.beginPath()
      context.moveTo(left + horizontal * corner, top)
      context.lineTo(left, top)
      context.lineTo(left, top + vertical * corner)
      context.stroke()
    }
    context.textBaseline = 'top'
    context.textAlign = 'right'
    context.font = '700 ' + unit * 0.028 + 'px monospace'
    context.fillStyle = '#FFFFFF'
    context.fillText(clipStyleTimecode(frame.time, fps), width - x - unit * 0.019, y + unit * 0.017)
  }
  context.restore()
}

let grainTile: HTMLCanvasElement | OffscreenCanvas | undefined
const grainPatterns = new WeakMap<ClipCanvas, CanvasPattern>()

function grainPattern(context: ClipCanvas): CanvasPattern | null {
  const existing = grainPatterns.get(context)
  if (existing) return existing
  if (!grainTile) {
    grainTile = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(96, 96) : document.createElement('canvas')
    grainTile.width = grainTile.height = 96
    const tileContext = grainTile.getContext('2d') as ClipCanvas | null
    if (!tileContext) return null
    const pixels = tileContext.createImageData(96, 96)
    let seed = 2166136261
    for (let index = 0; index < pixels.data.length; index += 4) {
      seed = Math.imul(seed, 1664525) + 1013904223
      const brightness = (seed >>> 25) * 2
      pixels.data.fill(brightness, index, index + 3)
      pixels.data[index + 3] = 48
    }
    tileContext.putImageData(pixels, 0, 0)
  }
  const pattern = context.createPattern(grainTile, 'repeat')
  if (pattern) grainPatterns.set(context, pattern)
  return pattern
}

export function drawClipFilm(context: ClipCanvas, box: ClipAperture, phase: number): void {
  context.save()
  const vignette = context.createRadialGradient(
    box.x + box.width / 2, box.y + box.height / 2, Math.min(box.width, box.height) * 0.26,
    box.x + box.width / 2, box.y + box.height / 2, Math.hypot(box.width, box.height) / 2,
  )
  vignette.addColorStop(0, '#00000000')
  vignette.addColorStop(1, '#120C0A76')
  context.fillStyle = vignette
  context.fillRect(box.x, box.y, box.width, box.height)
  const pattern = grainPattern(context)
  if (pattern) {
    const jitterX = Math.round(phase * 71)
    const jitterY = Math.round(phase * 137)
    context.translate(jitterX, jitterY)
    context.globalCompositeOperation = 'soft-light'
    context.fillStyle = pattern
    context.fillRect(box.x - jitterX, box.y - jitterY, box.width, box.height)
  }
  context.restore()
}

function wrappedText(context: ClipCanvas, copy: string, maxWidth: number): string[] {
  const words = copy.split(/\s+/)
  const lines: string[] = []
  let current = ''
  for (const word of words) {
    const candidate = current ? current + ' ' + word : word
    if (current && context.measureText(candidate).width > maxWidth) {
      lines.push(current)
      current = word
    } else current = candidate
  }
  if (current) lines.push(current)
  return lines
}

function placeTextBand(
  preferredTop: number,
  boxHeight: number,
  canvasHeight: number,
  unit: number,
  reserved: ClipTextBand[],
): number {
  const margin = unit * 0.07
  const gap = unit * 0.025
  const limit = canvasHeight - margin - boxHeight
  const preferred = Math.min(Math.max(preferredTop, margin), limit)
  const blocked = reserved.map(band => ({
    top: band.top - gap - boxHeight,
    bottom: band.bottom + gap,
  }))
  return [preferred, ...blocked.flatMap(band => [band.top, band.bottom])]
    .filter(top => top >= margin && top <= limit && blocked.every(band => top <= band.top || top >= band.bottom))
    .sort((first, second) => Math.abs(first - preferred) - Math.abs(second - preferred))[0] ?? preferred
}

export function drawClipStyleText(
  context: ClipCanvas,
  frame: ClipStyleFrame,
  width: number,
  height: number,
  captionBand: ClipTextBand | null,
): void {
  const unit = Math.min(width, height)
  const style = frame.style
  const reserved = captionBand ? [captionBand] : []
  if (style.hook && frame.hook.opacity > 0) {
    context.save()
    const editorial = style.presetId === 'editorial-emphasis'
    const maxWidth = width * 0.83
    let fontSize = Math.min(unit * 0.07, height * 0.09)
    const fontFamily = editorial ? CLIP_STYLE_SERIF : CLIP_STYLE_SANS
    context.font = '700 ' + fontSize + 'px ' + fontFamily
    let lines = wrappedText(context, style.hook, maxWidth)
    while (lines.length > 3 && fontSize > unit * 0.042) {
      fontSize *= 0.9
      context.font = '700 ' + fontSize + 'px ' + fontFamily
      lines = wrappedText(context, style.hook, maxWidth)
    }
    if (lines.length > 3) lines = [...lines.slice(0, 2), lines.slice(2).join(' ')]
    const lineHeight = fontSize * 1.12
    const textWidth = Math.min(maxWidth, Math.max(...lines.map(line => context.measureText(line).width)))
    const padding = unit * 0.023
    const x = (width - textWidth) / 2
    const boxHeight = lines.length * lineHeight + padding * 2
    const entranceRoom = unit * 0.025 + (style.presetId === 'word-highlight' ? fontSize * 0.48 : 0)
    const top = placeTextBand(height * 0.16 - padding, boxHeight + entranceRoom, height, unit, reserved)
    const y = top + padding + frame.hook.offset * unit
    reserved.push({ top, bottom: top + boxHeight + entranceRoom })
    context.globalAlpha *= frame.hook.opacity
    roundFramePath(context, { x: x - padding, y: y - padding, width: textWidth + padding * 2, height: boxHeight }, unit * 0.013)
    context.fillStyle = '#111919DA'
    context.fill()
    if (style.presetId === 'word-wipe') {
      context.beginPath()
      context.rect(x - padding, y - padding, (textWidth + padding * 2) * frame.hook.reveal, boxHeight)
      context.clip()
    }
    context.textBaseline = 'middle'
    context.textAlign = 'center'
    context.fillStyle = '#FDF7E8'
    lines.forEach((line, index) => {
      const lineY = y + (index + 0.53) * lineHeight
      if (style.presetId !== 'word-highlight' || frame.hook.reveal >= 0.999 || context.measureText(line).width > maxWidth) {
        context.fillText(line, width / 2, lineY, maxWidth)
        return
      }
      const units = Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(line), part => part.segment)
      let cursor = (width - context.measureText(line).width) / 2
      context.textAlign = 'left'
      const opacity = context.globalAlpha
      units.forEach((glyph, glyphIndex) => {
        const progress = Math.min(1, Math.max(0, frame.hook.reveal * 1.65 - 0.65 * glyphIndex / Math.max(1, units.length - 1)))
        context.globalAlpha = opacity * progress
        context.fillText(glyph, cursor, lineY + (1 - progress) * fontSize * 0.48)
        cursor += context.measureText(glyph).width
      })
      context.globalAlpha = opacity
      context.textAlign = 'center'
    })
    context.restore()
  }

  if (style.speaker.name && frame.speaker.reveal > 0) {
    const size = unit * 0.033
    const padding = unit * 0.022
    const x = width * 0.067
    const boxHeight = size * (style.speaker.role ? 2.15 : 1.12) + padding * 1.5
    const y = placeTextBand(height * 0.62, boxHeight, height, unit, reserved)
    context.save()
    context.font = '700 ' + size + 'px ' + CLIP_STYLE_SANS
    const nameWidth = context.measureText(style.speaker.name).width
    context.font = '700 ' + size * 0.72 + 'px ' + CLIP_STYLE_SANS
    const maxWidth = Math.min(width * 0.8, Math.max(nameWidth, context.measureText(style.speaker.role).width) + padding * 2.5)
    context.beginPath()
    context.rect(x, y, maxWidth * frame.speaker.reveal, boxHeight)
    context.clip()
    context.fillStyle = '#F9F3E5'
    context.fillRect(x, y, maxWidth, boxHeight)
    context.fillStyle = '#CBE883'
    context.fillRect(x, y, padding / 3, boxHeight)
    context.textBaseline = 'top'
    context.textAlign = 'left'
    context.fillStyle = '#171E1D'
    context.font = '700 ' + size + 'px ' + CLIP_STYLE_SANS
    context.fillText(style.speaker.name, x + padding, y + padding * 0.75, maxWidth - padding * 2)
    if (style.speaker.role) {
      context.font = '700 ' + size * 0.72 + 'px ' + CLIP_STYLE_SANS
      context.fillText(style.speaker.role, x + padding, y + padding * 0.84 + size * 1.05, maxWidth - padding * 2)
    }
    context.restore()
  }
}
