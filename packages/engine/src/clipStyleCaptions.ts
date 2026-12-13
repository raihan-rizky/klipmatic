import { captionTokensAt } from './captions'
import type { ClipCanvas, ClipStyleFrame } from './clipStyleCanvas'
import type { CompositeSpec } from './compositor'
import type { TranscriptWord } from './types'

export function drawStyledClipCaptions(
  context: ClipCanvas,
  spec: CompositeSpec,
  words: TranscriptWord[],
  time: number,
  frame: ClipStyleFrame,
): void {
  if (!spec.captions.enabled) return
  const tokens = captionTokensAt(words, time, spec.captions.maxWordsPerLine)
  if (tokens.length === 0) return
  const { width, height } = spec.output
  const preset = frame.style.presetId
  context.save()
  let size = spec.captions.fontSize
  context.font = '800 ' + size + 'px ' + spec.captions.fontFamily
  const measured = tokens.map(token => context.measureText(token.text).width)
  const naturalWidth = measured.reduce((total, value) => total + value, 0) + size * 0.24 * (tokens.length - 1)
  const fit = Math.min(1, width * 0.83 / Math.max(1, naturalWidth))
  size *= fit
  const gap = size * 0.24
  const totalWidth = naturalWidth * fit
  const padding = size * 0.24
  const y = height * spec.captions.positionY
  const center = width * (spec.captions.positionX ?? 0.5)
  let x = Math.min(Math.max(width * 0.06, center - totalWidth / 2), width * 0.94 - totalWidth)
  context.font = '800 ' + size + 'px ' + spec.captions.fontFamily
  context.textBaseline = 'middle'
  context.textAlign = 'left'
  context.fillStyle = spec.captions.backgroundColor
  context.beginPath()
  context.roundRect(x - padding, y - size * 0.68, totalWidth + padding * 2, size * 1.36, padding * 0.62)
  context.fill()

  for (const [index, token] of tokens.entries()) {
    const tokenWidth = measured[index]! * fit
    const motion = frame.words.get(token.start)
    const reveal = motion ? Math.min(1, Math.max(0, motion.reveal)) : 1
    const emphasis = motion ? Math.min(1, Math.max(0, motion.emphasis)) : 1
    context.save()
    context.fillStyle = token.active ? spec.captions.activeColor : spec.captions.textColor
    if (preset === 'word-highlight' && token.active && emphasis > 0) {
      context.beginPath()
      context.roundRect(x - gap * 0.16, y - size * 0.55, (tokenWidth + gap * 0.32) * emphasis, size * 1.1, gap * 0.32)
      context.fill()
      context.fillStyle = spec.captions.textColor
      if (emphasis > 0.45) {
        const color = Number.parseInt(spec.captions.activeColor.slice(1, 7), 16)
        const luminance = ((color >> 16) * 299 + (color >> 8 & 255) * 587 + (color & 255) * 114) / 1000
        context.fillStyle = luminance > 140 ? '#121A16' : '#FFFFFF'
      }
    } else if (preset === 'word-wipe') {
      context.beginPath()
      context.rect(x - gap * 0.15, y - size, Math.max(0, (tokenWidth + gap * 0.3) * reveal), size * 2)
      context.clip()
    } else if (preset === 'editorial-emphasis') {
      context.globalAlpha *= reveal
      context.translate(x, y)
      const scale = token.active ? 1 + 0.11 * (1 - reveal) : 1
      context.scale(scale, scale)
      context.translate(-x, -y + (1 - reveal) * size * 0.12)
    }
    context.fillText(token.text, x, y)
    context.restore()
    x += tokenWidth + gap
  }
  context.restore()
}
