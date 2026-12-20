import { expect, test, vi } from 'vitest'
import { DEFAULT_OUTPUT } from '../src/contracts'
import { layoutGeneratedText, paintGeneratedText } from '../src/generated-text'
import { GRAPHIC_ACCENTS, makeGraphicAccent } from '../src/graphic-accents'
import { canvasLayerGeometry } from '../src/layer-canvas-geometry'
import { createComposition, makeLayer, parseComposition, parseLayer, type LayerGroup } from '../src/layers'
import { sampleSceneCamera } from '../src/scene-camera'

test('whole quoted copy wraps an oversized token without substituting an excerpt', () => {
  const layer = { ...makeLayer('text', 'title', 0, 150), text: 'PanggungUtama', size: .10,
    textFit: { minSize: .10, maxReadingUnits: 1, verbatim: true, preserveWhole: true } }
  const layout = layoutGeneratedText(layer, { width: 65, height: 50, unit: 100 },
    (text, size) => ({ width: text.length * size, ascent: size * .8, descent: size * .2 }))
  expect(layout.lines.map(line => line.text).join('')).toBe(layer.text)
  expect(layout.needsReview).toBe(false)
})

test('keeps every word of a quoted two-line title despite the reading estimate', () => {
  const layer = { ...makeLayer('text', 'title', 0, 150), text: 'Panggung Utama Malam Ini', size: .10,
    textFit: { minSize: .10, maxReadingUnits: 1, verbatim: true, preserveWhole: true } }
  const layout = layoutGeneratedText(layer, { width: 140, height: 34, unit: 100 },
    (text, size) => ({ width: text.length * size, ascent: size * .8, descent: size * .2 }))
  expect(layout.lines.map(line => line.text)).toEqual(['Panggung Utama', 'Malam Ini'])
  expect(layout.needsReview).toBe(false)
})

test('fits a long word whole before splitting graphemes and flags an infeasible excerpt', () => {
  const layer = { ...makeLayer('text', 'title', 0, 150), text: 'PanggungUtama', size: .10,
    textFit: { minSize: .06, maxReadingUnits: 1, verbatim: true, preserveWhole: true } }
  const measure = (text: string, size: number) => ({ width: text.length * size, ascent: size * .8, descent: size * .2 })
  const fit = layoutGeneratedText(layer, { width: 84, height: 30, unit: 100 }, measure)
  expect(fit.lines.map(line => line.text)).toEqual([layer.text])
  const tiny = layoutGeneratedText(layer, { width: 22, height: 7, unit: 100 }, measure)
  expect(tiny.needsReview).toBe(true)
  expect(tiny.lines[0]?.text).toMatch(/.+…$/u)
})

test('camera framing and editor hit boxes follow the shot timing while the subtitle stays pinned', () => {
  const group: LayerGroup = { id: 'shot', scene: true, name: 'Detail', styleId: 'auto', start: 0, end: 90,
    hidden: false, opacity: 1, scale: 1, x: 0, y: 0, presentation: 'separate', camera: { move: 'push-in', amount: .12 } }
  const artwork = { ...makeLayer('shape', 'wheel', 0, 90), groupId: group.id }
  const title = { ...makeLayer('text', 'subtitle', 0, 90), groupId: group.id, subtitleAnimation: 'word-reveal' as const }
  const scene = parseComposition({ ...createComposition(DEFAULT_OUTPUT), groups: [group], layers: [artwork, title] })
  const sample = (frame: number, end = 90) => canvasLayerGeometry(scene, frame, { hasImage: () => false,
    timing: { id: group.id, start: 0, end } })
  const start = sample(0), finish = sample(89)
  expect(finish[0]!.bounds.width).toBeCloseTo(start[0]!.bounds.width * 1.12)
  expect(finish[0]!.parentScale).toBeCloseTo(1.12)
  expect(finish[1]!.bounds).toEqual(start[1]!.bounds)
  expect(sample(44, 45)).toEqual(finish)
})

test('centered word reveal clips the laid-out line at word boundaries and holds the complete subtitle', () => {
  const layer = { ...makeLayer('text', 'subtitle', 12, 102), align: 'center' as const,
    text: 'Gigi roda berputar', subtitleAnimation: 'word-reveal' as const }
  const layout = layoutGeneratedText(layer, { width: 240, height: 80, unit: 600 },
    text => ({ width: text.length * 8, ascent: 16, descent: 4 }))
  const rect = vi.fn(), fillText = vi.fn()
  const ctx = { save() {}, restore() {}, beginPath() {}, clip() {}, rect, fillText,
    measureText: (text: string) => ({ width: text.length * 8 }), globalAlpha: 1 } as unknown as CanvasRenderingContext2D
  function paint(frame: number) {
    rect.mockClear()
    paintGeneratedText(ctx, layer, layout, 240, 80, undefined, { frame, start: 12, end: 102, fps: 30 })
    return rect.mock.calls.at(-1)
  }
  expect(paint(16)).toEqual([(240 - layer.text.length * 8) / 2, 0, 32, 80])
  expect(paint(72)).toEqual([0, 0, 240, 80])
  expect(fillText).toHaveBeenLastCalledWith(layer.text, 120, layout.lines[0]!.baseline)
  expect(paint(16)?.[2]).toBe(32)
})

test('camera pans reach opposite edges of their overscan and a pull-out returns to the original framing', () => {
  const shot = { start: 20, end: 51 }
  const art = makeLayer('shape', 'detail', 20, 51)
  const sample = (move: 'pan-left' | 'pan-right' | 'pull-out', frame: number) =>
    sampleSceneCamera({ move, amount: .1 }, art, frame, shot)!
  expect(sample('pan-left', 20).x).toBeCloseTo(-.1)
  expect(sample('pan-right', 50)).toEqual(sample('pan-left', 20))
  expect(sample('pan-left', 50).x).toBeCloseTo(0)
  expect(sample('pan-right', 20)).toEqual(sample('pan-left', 50))
  expect(sample('pull-out', 20).scale).toBe(1.1)
  expect(sample('pull-out', 50).scale).toBe(1)
})

test('fade-up and line wipe finish within a third of a short subtitle', () => {
  const layer = { ...makeLayer('text', 'caption', 0, 16), size: .05, text: 'Roda', align: 'left' as const }
  const layout = { lines: [{ text: 'Roda', baseline: 20 }], fontSize: 20, needsReview: false }
  const translate = vi.fn(), rect = vi.fn()
  const ctx = { save() {}, restore() {}, beginPath() {}, clip() {}, rect, translate, fillText() {},
    measureText: () => ({ width: 80 }), globalAlpha: 1 } as unknown as CanvasRenderingContext2D
  const paint = (subtitleAnimation: 'fade-up' | 'line-wipe', frame: number) =>
    paintGeneratedText(ctx, { ...layer, subtitleAnimation }, layout, 160, 40, undefined, { frame, start: 0, end: 16, fps: 30 })
  paint('fade-up', 0)
  expect(translate).toHaveBeenCalledWith(0, 4)
  expect(ctx.globalAlpha).toBe(0)
  ctx.globalAlpha = 1
  paint('line-wipe', 2)
  expect(rect).toHaveBeenLastCalledWith(0, 0, 32, 40)
  paint('line-wipe', 5)
  expect(rect).toHaveBeenLastCalledWith(0, 0, 160, 40)
})

test('balances a centered subtitle without altering explicit breaks or splitting a word', () => {
  const layer = { ...makeLayer('text', 'caption', 0, 90), align: 'center' as const,
    text: 'Roda kecil berputar lebih cepat', subtitleAnimation: 'word-reveal' as const }
  const arrange = (text: string) => layoutGeneratedText({ ...layer, text }, { width: 205, height: 95, unit: 500 },
    line => ({ width: line.length * 8, ascent: 16, descent: 4 })).lines.map(row => row.text)
  expect(arrange(layer.text)).toEqual(['Roda kecil berputar', 'lebih cepat'])
  expect(arrange('Roda kecil berputar lebih\ncepat')).toEqual(['Roda kecil berputar lebih', 'cepat'])
})

test.each(GRAPHIC_ACCENTS)('$name remains an ordinary independent shape bounded by the scene end', ({ id }) => {
  const graphic = makeGraphicAccent(id, 'accent', 275, 290, DEFAULT_OUTPUT, '#acdced')
  expect(parseLayer(graphic, 300)).toMatchObject({ kind: 'shape', start: 275, end: 290, easing: 'smooth' })
  expect(graphic.drawing?.length).toBeGreaterThan(0)
  expect(graphic.keyframes?.at(-1)?.[5]).toBe(0)
  expect(makeGraphicAccent(id, 'last', 299, 300, DEFAULT_OUTPUT, '#acdced').keyframes).toBeUndefined()
})
