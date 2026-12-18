import type { TextLayer } from './layers'

type TextMetrics = { width: number; ascent: number; descent: number }
export type TextMeasurer = (text: string, fontSize: number) => TextMetrics
type TextBox = { width: number; height: number; unit: number }
export interface GeneratedTextLayout {
  lines: Array<{ text: string; baseline: number }>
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

  function linesAt(text: string, size: number, readingLimit = limit): GeneratedTextLayout['lines'] | null {
    if (cost(text) > readingLimit) return null
    const lines: GeneratedTextLayout['lines'] = []
    let bottom = 0
    let inkBottom = 0
    const push = (line: string) => {
      const metrics = measure(line || 'Mg', size)
      const baseline = bottom + metrics.ascent
      inkBottom = baseline + metrics.descent
      bottom += Math.max(size * 1.12, metrics.ascent + metrics.descent + size * .06)
      lines.push({ text: line, baseline })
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
        if (measure(segment, size).width > box.width) return null
        line = segment
      }
      if (!push(line.trimEnd())) return null
    }
    if (!fit?.verticalAlign) return lines
    const offset = (box.height - inkBottom) * (fit.verticalAlign === 'center' ? .5 : 1)
    return lines.map(line => ({ ...line, baseline: line.baseline + offset }))
  }

  function fitCopy(text: string, readingLimit = limit): GeneratedTextLayout | null {
    const atMin = linesAt(text, min, readingLimit)
    if (!atMin) return null
    let best = { lines: atMin, fontSize: min, needsReview: false }
    let low = Math.ceil(min), high = Math.floor(layer.size * box.unit)
    while (low <= high) {
      const fontSize = Math.floor((low + high) / 2)
      const lines = linesAt(text, fontSize, readingLimit)
      if (lines) {
        best = { lines, fontSize, needsReview: false }
        low = fontSize + 1
      } else high = fontSize - 1
    }
    return best
  }

  const copy = layer.text.trim()
  const whole = fitCopy(copy)
  if (whole) return whole
  const alternate = !fit?.verbatim && fit?.alternate?.trim()
  const shorter = alternate ? fitCopy(alternate) : null
  if (shorter) return shorter
  if (!fit?.verbatim) {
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
  layout: GeneratedTextLayout, width: number, height: number, motion?: { rise?: TextMotion; focus?: TextMotion }) {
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
  for (const line of layout.lines) {
    ctx.save()
    const rise = motion?.rise, focus = motion?.focus
    const lift = rise ? rise.amount * (1 - rise.progress) : 0
    const blur = focus ? focus.amount * (1 - focus.progress) : 0
    ctx.globalAlpha *= (1 - lift) * (1 - blur)
    if (blur && 'filter' in ctx) ctx.filter = `blur(${20 * blur}px)`
    ctx.fillText(line.text, anchor, line.baseline + lift * layout.fontSize)
    ctx.restore()
  }
  ctx.restore()
}
