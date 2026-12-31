import { captionTokensAt, type CaptionToken } from './captions'
import { CLIP_STYLE_SERIF, type ClipAperture, type ClipCanvas, type ClipStyleFrame, type ClipTextBand } from './clipStyleCanvas'
import type { CompositeSpec } from './compositor'
import { CAPTION_FONTS, DEFAULT_CAPTION_WRAP, type TranscriptWord } from './types'

type Piece = { token: CaptionToken; text: string; featured: boolean }
type Word = Piece & { font: string; width: number; bearing: number; ascent: number; descent: number }
type Line = { words: Word[]; width: number; ascent: number; descent: number }
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const connector = /^(?:dan|atau|tapi|yang|untuk|dengan|dari|di|ke|pada|lalu|agar|serta|karena|the|a|an|and|or|but|with|for|of|to|in|on|at|then)$/iu
const relativePadding = 0.36
export const CAPTION_SAFE_INSET = 0.04

export function captionArea(spec: CompositeSpec, picture?: ClipAperture): ClipAperture {
  const { width, height } = spec.output
  if (!picture || spec.captions.fitToVideo === false) return { x: 0, y: 0, width, height }
  const x = Math.max(0, picture.x)
  const y = Math.max(0, picture.y)
  return {
    x, y,
    width: Math.max(0, Math.min(width, picture.x + picture.width) - x),
    height: Math.max(0, Math.min(height, picture.y + picture.height) - y),
  }
}

function positionWithin(length: number, block: number, anchor: number) {
  const inset = length * CAPTION_SAFE_INSET
  return Math.max(inset, Math.min(length * anchor - block / 2, length - inset - block))
}

export function reservedCaptionBand(spec: CompositeSpec, area: ClipAperture, box: ClipAperture | null): ClipTextBand | null {
  if (!area.width || !area.height) return null
  const { fontSize, wrap = DEFAULT_CAPTION_WRAP } = spec.captions
  const height = Math.min(area.height * (1 - 2 * CAPTION_SAFE_INSET), fontSize * (wrap.lines * 1.28 + relativePadding))
  const top = area.y + positionWithin(area.height, height, spec.captions.positionY)
  return { top: Math.min(top, box?.y ?? top), bottom: Math.max(top + height, box ? box.y + box.height : 0) }
}

function wrapCaption(
  pieces: Piece[],
  measure: (piece: Piece, text: string) => Word,
  maxWidth: number,
  maxLines: number,
  gap: number,
  stackAccent: boolean,
): Line[] | null {
  if (maxWidth <= 0) return null
  const lines: Line[] = []
  const newLine = (): Line => {
    const line: Line = { words: [], width: 0, ascent: 0, descent: 0 }
    lines.push(line)
    return line
  }
  let line = newLine()
  function append(word: Word) {
    line.width += (line.words.length ? gap : 0) + word.width
    line.words.push(word)
    line.ascent = Math.max(line.ascent, word.ascent)
    line.descent = Math.max(line.descent, word.descent)
  }
  for (const piece of pieces) {
    const word = measure(piece, piece.text)
    if (line.words.length && ((stackAccent && piece.featured) || line.width + gap + word.width > maxWidth)) {
      if (lines.length === maxLines) return null
      line = newLine()
    }
    if (word.width <= maxWidth) {
      append(word)
      continue
    }
    if (maxLines === 1) return null
    let part: Word | undefined
    for (const { segment } of graphemes.segment(piece.text)) {
      const joined = measure(piece, (part?.text ?? '') + segment)
      if (part && joined.width > maxWidth) {
        append(part)
        if (lines.length === maxLines) return null
        line = newLine()
        part = measure(piece, segment)
      } else {
        part = joined
      }
      if (part.width > maxWidth) return null
    }
    if (part) append(part)
  }
  return lines
}

export function drawClipCaptions(
  context: ClipCanvas,
  spec: CompositeSpec,
  words: TranscriptWord[],
  time: number,
  area: ClipAperture,
  frame?: ClipStyleFrame,
): ClipAperture | null {
  const config = spec.captions
  if (!config.enabled || !area.width || !area.height) return null
  const pieces = captionTokensAt(words, time, config.maxWordsPerLine).flatMap(token =>
    token.text.trim().split(/\s+/u).filter(Boolean).map(text => ({ token, text, featured: false })))
  if (!pieces.length) return null

  const { width: wrapWidth, lines: maxLines } = config.wrap ?? DEFAULT_CAPTION_WRAP
  const preset = frame?.style.presetId
  const animate = frame?.style.captionMotion
  const clean = preset === 'clean-subtitles'
  const quote = preset === 'editorial-quote'
  const marker = preset === 'violet-marker'
  const neon = preset === 'neon-punch'
  const serif = preset === 'gold-serif'
  const tiered = neon || serif
  if (tiered) {
    const accent = [...pieces].reverse().find(piece => {
      const word = piece.text.replace(/^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu, '')
      return word.length > 0 && !connector.test(word)
    }) ?? pieces[pieces.length - 1]!
    accent.featured = true
    if (neon) accent.text = accent.text.toUpperCase()
  }
  const font = CAPTION_FONTS.find(item => item.value === config.fontFamily)
  const weight = font && 'weight' in font ? font.weight : clean || quote ? 700 : 800
  const widthLimit = area.width * Math.min(wrapWidth, 1 - 2 * CAPTION_SAFE_INSET)
  const heightLimit = area.height * (1 - 2 * CAPTION_SAFE_INSET)

  context.save()
  context.textBaseline = 'middle'
  context.textAlign = 'left'
  function layout(size: number) {
    const normalFont = weight + ' ' + size + 'px ' + config.fontFamily
    const accentFont = serif
      ? 'italic 700 ' + size * 1.18 + 'px ' + CLIP_STYLE_SERIF
      : weight + ' ' + size * 1.12 + 'px ' + config.fontFamily
    const measure = (piece: Piece, text: string): Word => {
      const face = piece.featured ? accentFont : normalFont
      if (context.font !== face) context.font = face
      const metrics = context.measureText(text)
      const bearing = Math.max(0, metrics.actualBoundingBoxLeft ?? 0)
      const width = bearing + Math.max(metrics.width, metrics.actualBoundingBoxRight ?? 0)
      // Reserve the full motion and outline so line breaks stay fixed during playback.
      const ascent = Math.max(size * .64, (metrics.actualBoundingBoxAscent ?? size * .5) + size * .18)
      const descent = Math.max(size * .64, (metrics.actualBoundingBoxDescent ?? size * .5) + size * .14)
      return { ...piece, text, font: face, width, bearing, ascent, descent }
    }
    const padding = size * relativePadding
    const fit = (stack: boolean) => {
      const lines = wrapCaption(pieces, measure, widthLimit - padding * 2, maxLines, size * .24, stack)
      if (!lines) return null
      const height = lines.reduce((sum, line) => sum + line.ascent + line.descent, padding)
      if (height > heightLimit) return null
      return { lines, height, width: Math.max(...lines.map(line => line.width)) + padding * 2 }
    }
    return (tiered && maxLines > 1 ? fit(true) : null) ?? fit(false)
  }
  let size = config.fontSize
  let block = layout(size)
  if (!block) {
    let low = 0
    let high = size
    for (let step = 0; step < 14; step++) {
      const middle = (low + high) / 2
      const candidate = layout(middle)
      if (candidate) {
        low = middle
        block = candidate
      } else high = middle
    }
    size = low
  }
  if (!block) {
    context.restore()
    return null
  }

  const padding = size * relativePadding
  const { lines, width, height } = block
  const left = area.x + positionWithin(area.width, width, config.positionX ?? .5)
  const top = area.y + positionWithin(area.height, height, config.positionY)
  const gap = size * .24
  context.fillStyle = config.backgroundColor
  if (preset && !quote) {
    context.beginPath()
    context.roundRect(left, top, width, height, padding * (clean ? .36 : .75))
    context.fill()
  } else context.fillRect(left, top, width, height)
  if (quote) {
    context.fillStyle = config.activeColor
    context.fillRect(left, top, padding * .25, height)
  }
  let lineTop = top + padding / 2
  for (const line of lines) {
    let x = quote ? left + padding : left + (width - line.width) / 2
    const y = lineTop + line.ascent
    for (const word of line.words) {
      const motion = animate ? frame?.words.get(word.token.start) : undefined
      const reveal = Math.min(1, Math.max(0, motion?.reveal ?? 1))
      const emphasis = Math.min(1, Math.max(0, motion?.emphasis ?? 1))
      context.save()
      context.font = word.font
      const active = word.token.active
      context.fillStyle = active && !clean && !quote ? config.activeColor : config.textColor
      if (marker || tiered) {
        context.fillStyle = config.textColor
        if (marker && active) {
          context.fillStyle = config.activeColor
          context.beginPath()
          context.roundRect(x - gap * .16, y + size * .14, (word.width + gap * .32) * (.24 + .76 * reveal), size * .3, size * .12)
          context.fill()
          context.fillStyle = config.textColor
        } else if (word.featured) {
          if (neon) {
            const gradient = context.createLinearGradient(x, y, x + word.width, y)
            gradient.addColorStop(0, '#FF70C5')
            gradient.addColorStop(1, config.activeColor)
            context.fillStyle = gradient
          } else context.fillStyle = config.activeColor
          if (animate && active) context.translate(0, (1 - reveal) * size * .10)
        }
        context.strokeStyle = '#18111BE0'
        context.lineJoin = 'round'
        context.lineWidth = size * (neon ? .075 : .055)
        context.strokeText(word.text, x + word.bearing, y)
      } else if (preset === 'word-highlight' && animate && active && emphasis > 0) {
        context.beginPath()
        context.roundRect(x - gap * .16, y - size * .55, (word.width + gap * .32) * emphasis, size * 1.1, gap * .32)
        context.fill()
        const color = Number.parseInt(config.activeColor.slice(1, 7), 16)
        const luminance = ((color >> 16) * 299 + (color >> 8 & 255) * 587 + (color & 255) * 114) / 1000
        context.fillStyle = emphasis <= .45 ? config.textColor : luminance > 140 ? '#121A16' : '#FFFFFF'
      } else if (preset === 'word-wipe' && animate) {
        context.beginPath()
        context.rect(x - gap * .15, lineTop, (word.width + gap * .3) * reveal, line.ascent + line.descent)
        context.clip()
      } else if (preset === 'editorial-emphasis' && animate) {
        context.globalAlpha *= reveal
        context.translate(0, (1 - reveal) * size * .12)
      } else if (preset === 'karaoke-pop' && active) {
        context.translate(0, -Math.sin(reveal * Math.PI) * size * .16)
      }
      context.fillText(word.text, x + word.bearing, y)
      context.restore()
      x += word.width + gap
    }
    lineTop += line.ascent + line.descent
  }
  context.restore()
  return { x: left, y: top, width, height }
}
