import type { TextLayer } from './layers'

type TextMetrics = { width: number; ascent: number; descent: number }
export type TextMeasurer = (text: string, fontSize: number) => TextMetrics
type TextBox = { width: number; height: number; unit: number }
export interface GeneratedTextLayout {
  lines: Array<{ text: string; baseline: number; wordEnds?: number[] }>
  fontSize: number
  needsReview: boolean
}

// Keep these functions self-contained for the isolated legacy export bundle.
export function layoutGeneratedText(layer: TextLayer, box: TextBox, measure: TextMeasurer): GeneratedTextLayout {
  const fit = layer.textFit
  const min = Math.min(layer.size, fit?.minSize ?? layer.size) * box.unit
  const words = new Intl.Segmenter(undefined, { granularity: 'word' })
  const letters = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  const usesWordSegmentation = /[\p{Ideographic}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u
  const segments = (text: string) => usesWordSegmentation.test(text) ? Array.from(words.segment(text)) :
    Array.from(text.matchAll(/\s+|\S+/gu), match => ({ segment: match[0], index: match.index }))
  const cost = (text: string) => (text.match(/[\p{L}\p{N}\p{M}]+(?:[-‐‑’'][\p{L}\p{N}\p{M}]+)*/gu) ?? []).reduce((count, word) =>
    count + (usesWordSegmentation.test(word) ? Math.ceil(Array.from(letters.segment(word)).length / 2) : 1), 0,
  )
  const limit = fit?.maxReadingUnits ?? Infinity

  function linesAt(text: string, size: number, readingLimit = limit, splitWords = false): GeneratedTextLayout['lines'] | null {
    if (cost(text) > readingLimit) return null
    const lines: GeneratedTextLayout['lines'] = []
    let bottom = 0
    let inkBottom = 0
    const push = (line: string) => {
      const metrics = measure(line || 'Mg', size)
      const baseline = bottom + metrics.ascent
      inkBottom = baseline + metrics.descent
      bottom += Math.max(size * 1.12, metrics.ascent + metrics.descent + size * .06)
      const wordEnds = layer.subtitleAnimation === 'word-reveal'
        ? segments(line).filter(part => part.segment.trim()).map(part => part.index + part.segment.length)
        : undefined
      lines.push({ text: line, baseline, ...(wordEnds && { wordEnds }) })
      return metrics.width <= box.width && inkBottom <= box.height
    }
    for (const paragraph of text.split(/\r\n|\r|\n/u)) {
      let line = ''
      // Word segmentation also finds line-break opportunities in scripts with no spaces.
      for (const { segment } of segments(paragraph)) {
        if (!segment.trim()) {
          if (line) line += segment
          continue
        }
        if (measure(line + segment, size).width <= box.width) {
          line += segment
          continue
        }
        if (line && !push(line.trimEnd())) return null
        line = ''
        if (measure(segment, size).width <= box.width) {
          line = segment
        } else {
          if (!splitWords) return null
          for (const letter of letters.segment(segment)) {
            if (line && measure(line + letter.segment, size).width > box.width) {
              if (!push(line)) return null
              line = ''
            }
            line += letter.segment
          }
        }
      }
      if (!push(line.trimEnd())) return null
    }
    if (!fit?.verticalAlign) return lines
    const offset = (box.height - inkBottom) * (fit.verticalAlign === 'center' ? .5 : 1)
    return lines.map(line => ({ ...line, baseline: line.baseline + offset }))
  }

  function fitCopy(text: string, readingLimit = limit, splitWords = false): GeneratedTextLayout | null {
    const atMin = linesAt(text, min, readingLimit, splitWords)
    if (!atMin) return null
    let best = { lines: atMin, fontSize: min, needsReview: false }
    let low = Math.ceil(min), high = Math.floor(layer.size * box.unit)
    while (low <= high) {
      const fontSize = Math.floor((low + high) / 2)
      const lines = linesAt(text, fontSize, readingLimit, splitWords)
      if (lines) {
        best = { lines, fontSize, needsReview: false }
        low = fontSize + 1
      } else high = fontSize - 1
    }
    // Balance centered two-line subtitles once, at their final font size.
    // An explicit line break belongs to the author and takes precedence.
    if (!splitWords && layer.subtitleAnimation != null && layer.align === 'center' && best.lines.length === 2 && !/[\r\n]/u.test(text)) {
      const upper = best.lines[0]!.text, lower = best.lines[1]!.text
      const widthOf = (line: string) => measure(line, best.fontSize).width
      let widest = Math.max(widthOf(upper), widthOf(lower))
      let balanced: string | undefined
      for (const part of segments(upper)) {
        if (!part.index || !part.segment.trim()) continue
        const first = text.slice(0, part.index).trimEnd(), second = text.slice(part.index)
        const candidate = Math.max(widthOf(first), widthOf(second))
        if (candidate < widest) {
          widest = candidate
          balanced = first + '\n' + second
        }
      }
      const lines = balanced && linesAt(balanced, best.fontSize, readingLimit)
      if (lines && lines.length === 2) best.lines = lines
    }
    return best
  }

  const copy = layer.text.trim()
  const whole = fitCopy(copy, fit?.preserveWhole ? Infinity : limit)
  if (whole) return whole
  if (fit?.preserveWhole) {
    const wrapped = fitCopy(copy, Infinity, true)
    if (wrapped) return wrapped
  }
  const alternate = !fit?.preserveWhole && !fit?.verbatim && fit?.alternate?.trim()
  const shorter = alternate ? fitCopy(alternate) : null
  if (shorter) return shorter
  if (!fit?.preserveWhole && !fit?.verbatim) {
    const sentence = Array.from(new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(copy))[0]?.segment.trim()
    const complete = sentence && sentence !== copy ? fitCopy(sentence) : null
    if (complete) return complete
    const fullCopy = fitCopy(copy, Infinity)
    if (fullCopy) return { ...fullCopy, needsReview: true }
  }
  const tokens = segments(copy)
  const boundaries = tokens.filter(item => item.segment.trim()).map(item => item.index + item.segment.length)
  const tryExcerpt = (ends: number[]) => {
    let low = 0, high = ends.length - 1
    let best: GeneratedTextLayout['lines'] | null = null
    while (low <= high) {
      const mid = Math.floor((low + high) / 2)
      const prefix = copy.slice(0, ends[mid]).trimEnd()
      const lines = linesAt(prefix + '…', min)
      if (lines) { best = lines; low = mid + 1 }
      else high = mid - 1
    }
    return best
  }
  const lines = tryExcerpt(boundaries) ?? tryExcerpt(Array.from(letters.segment(copy), part => part.index + part.segment.length)) ?? linesAt('…', min) ?? []
  return { lines, fontSize: min, needsReview: true }
}

export type TextMotion = { progress: number; amount: number }

export function paintGeneratedText(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, layer: TextLayer,
  layout: GeneratedTextLayout, width: number, height: number, motion?: { rise?: TextMotion; focus?: TextMotion },
  clock?: { frame: number; start: number; end: number; fps: number }) {
  ctx.save()
  ctx.beginPath()
  ctx.rect(0, 0, width, height)
  ctx.clip()
  if (layer.textFit?.backingColor) {
    ctx.fillStyle = layer.textFit.backingColor
    ctx.fillRect(0, 0, width, height)
  }
  ctx.font = `${layer.weight} ${layout.fontSize}px "${layer.font}", sans-serif`
  ctx.fillStyle = layer.color
  ctx.textAlign = layer.align
  ctx.textBaseline = 'alphabetic'
  const anchor = layer.align === 'right' ? width : layer.align === 'center' ? width / 2 : 0
  // Lay out the entire subtitle first. Revealing words must never reflow a line.
  const entrance = clock ? Math.min(clock.fps * .75, (clock.end - clock.start - 1) / 3) : 0
  const progress = clock && entrance > 0 ? Math.max(0, Math.min(1, (clock.frame - clock.start) / entrance)) : 1
  const style = progress < 1 ? layer.subtitleAnimation : null
  const words = style === 'word-reveal' ? layout.lines.reduce((count, line) => count + (line.wordEnds?.length ?? 0), 0) : 0
  let remaining = Math.ceil(words * progress)
  for (const [row, line] of layout.lines.entries()) {
    ctx.save()
    const rise = motion?.rise, focus = motion?.focus
    const lift = rise ? rise.amount * (1 - rise.progress) : 0
    const blur = focus ? focus.amount * (1 - focus.progress) : 0
    ctx.globalAlpha *= (1 - lift) * (1 - blur)
    if (style === 'fade-up') {
      const rest = (1 - progress) ** 3
      ctx.globalAlpha *= 1 - rest
      ctx.translate(0, layout.fontSize * .20 * rest)
    } else if (style === 'word-reveal' || style === 'line-wipe') {
      const full = ctx.measureText(line.text).width
      let extent = full * Math.max(0, Math.min(1, progress * layout.lines.length - row))
      if (style === 'word-reveal' && line.wordEnds) {
        const count = Math.min(remaining, line.wordEnds.length)
        extent = count ? ctx.measureText(line.text.slice(0, line.wordEnds[count - 1])).width : 0
        remaining -= count
      }
      const left = layer.align === 'left' ? 0 : layer.align === 'center' ? (width - full) / 2 : width - full
      const rtl = /^[^\p{L}]*[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(line.text)
      ctx.beginPath()
      ctx.rect(left + (rtl ? full - extent : 0), 0, extent, height)
      ctx.clip()
    }
    if (blur && 'filter' in ctx) ctx.filter = `blur(${20 * blur}px)`
    ctx.fillText(line.text, anchor, line.baseline + lift * layout.fontSize)
    ctx.restore()
  }
  ctx.restore()
}
