import { describe, expect, test, vi } from 'vitest'
import { activeLayerImageIds, createLayerCanvasRenderer, type LayerCanvasContext } from '../src/layer-canvas'
import { canvasLayerGeometry } from '../src/layer-canvas-geometry'
import { createComposition, makeLayer, parseComposition, type LayerGroup } from '../src/layers'
import { DEFAULT_OUTPUT } from '../src/contracts'
import { layoutGeneratedText } from '../src/generated-text'

describe('canvas layer frames', () => {
  test('fits a wrapped title inside both dimensions', () => {
    const layer = { ...makeLayer('text', 'title', 0, 90), size: .10, text: 'A clear title', textFit: { minSize: .04, maxReadingUnits: 6 } }
    const layout = layoutGeneratedText(layer, { width: 180, height: 96, unit: 1080 }, (text, size) =>
      ({ width: Array.from(text).length * size * .5, ascent: size * .8, descent: size * .2 }),
    )
    expect(layout.lines.map(line => line.text).join(' ')).toBe('A clear title')
    expect(layout.fontSize).toBeGreaterThanOrEqual(43.2)
    expect(layout.lines.every(line => line.text.length * layout.fontSize * .5 <= 180)).toBe(true)
    expect(layout.lines.at(-1)!.baseline + layout.fontSize * .2).toBeLessThanOrEqual(96)
  })

  test('uses a coherent shorter line when generated copy exceeds its reading budget', () => {
    const layer = { ...makeLayer('text', 'title', 0, 90), text: 'Wait for the cat to walk over first.',
      textFit: { minSize: .04, maxReadingUnits: 3, alternate: 'Let it approach' } }
    const layout = layoutGeneratedText(layer, { width: 770, height: 160, unit: 1080 }, (text, size) =>
      ({ width: text.length * size * .46, ascent: size * .8, descent: size * .2 }),
    )
    expect(layout.lines.map(line => line.text)).toEqual(['Let it approach'])
  })

  test('keeps hyphenated words together and aligns fitted copy to the bottom', () => {
    const layer = { ...makeLayer('text', 'title', 0, 90), size: .04, text: 'Jangan buru-buru',
      textFit: { minSize: .04, maxReadingUnits: 2, verticalAlign: 'bottom' as const } }
    const layout = layoutGeneratedText(layer, { width: 120, height: 100, unit: 1000 }, (text, size) =>
      ({ width: text.length * size * .3, ascent: size * .8, descent: size * .2 }),
    )
    expect(layout.lines.map(line => line.text)).toEqual(['Jangan', 'buru-buru'])
    expect(layout.lines.at(-1)?.baseline).toBe(92)
  })

  test('sizes a long word to keep it whole before breaking the line', () => {
    const layer = { ...makeLayer('text', 'title', 0, 90), size: .12, text: 'Kepercayaan tumbuh.',
      textFit: { minSize: .05, maxReadingUnits: 8 } }
    const layout = layoutGeneratedText(layer, { width: 500, height: 270, unit: 1000 }, (text, size) =>
      ({ width: text.length * size * .52, ascent: size * .8, descent: size * .2 }),
    )
    expect(layout.lines.map(line => line.text)).toEqual(['Kepercayaan', 'tumbuh.'])
  })

  test('flags short reading time without reducing a generated instruction to a fragment', () => {
    const layer = { ...makeLayer('text', 'title', 0, 90), text: 'Jangan mengejar kucing.',
      textFit: { minSize: .04, maxReadingUnits: 1 } }
    const layout = layoutGeneratedText(layer, { width: 900, height: 200, unit: 1000 }, (text, size) =>
      ({ width: text.length * size * .46, ascent: size * .8, descent: size * .2 }),
    )
    expect(layout.lines.map(line => line.text).join(' ')).toBe(layer.text)
    expect(layout.needsReview).toBe(true)
  })

  test('previews a legible excerpt while preserving verbatim text and grapheme boundaries', () => {
    const wording = '👍🏽👍🏽👍🏽👍🏽👍🏽 extra words'
    const layer = { ...makeLayer('text', 'title', 0, 90), size: .05, text: wording,
      textFit: { minSize: .05, maxReadingUnits: 12, verbatim: true, alternate: 'Different text' } }
    const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    const layout = layoutGeneratedText(layer, { width: 85, height: 55, unit: 1080 }, (text, size) =>
      ({ width: Array.from(graphemes.segment(text)).length * size * .5, ascent: size * .8, descent: size * .2 }),
    )
    expect(layout.needsReview).toBe(true)
    expect(layout.lines.map(line => line.text)).toEqual(['👍🏽👍🏽…'])
    expect(layer.text).toBe(wording)
  })
  test('loads only visible images and intersects group timing with a trim preview', () => {
    const group: LayerGroup = { id: 'group', name: 'Group', styleId: 'caption-news', presentation: 'grouped', start: 20, end: 60, x: 0, y: 0, scale: 1, opacity: 1, hidden: false }
    const image = { ...makeLayer('image', 'image', 30, 90), assetId: 'photo', groupId: group.id }
    const scene = { ...createComposition(DEFAULT_OUTPUT), layers: [image, makeLayer('image', 'empty', 0, 90)], groups: [group] }
    expect(activeLayerImageIds(scene, 29)).toEqual([])
    expect(activeLayerImageIds(scene, 30)).toEqual(['photo'])
    expect(activeLayerImageIds(scene, 60)).toEqual([])
    expect(activeLayerImageIds(scene, 45, { id: 'image', start: 50, end: 90 })).toEqual([])
    expect(activeLayerImageIds(scene, 25, [
      { id: 'group', start: 0, end: 50 }, { id: 'image', start: 10, end: 40 },
    ])).toEqual(['photo'])
    expect(activeLayerImageIds({ ...scene, groups: [{ ...group, hidden: true }] }, 30)).toEqual([])
  })

  test('keeps animated graphemes together and samples the same frame after a seek', () => {
    const headline = { ...makeLayer('text', 'headline', 0, 120), text: 'Cafe\u0301 👍🏽' }
    const rise = { ...makeLayer('effect', 'rise', 0, 90), effect: 'rise' as const, targetId: 'headline' }
    const scene = { ...createComposition(DEFAULT_OUTPUT), layers: [headline, rise] }
    const fillText = vi.fn()
    const context = {
      canvas: { width: scene.output.width, height: scene.output.height },
      save: vi.fn(), restore: vi.fn(), setTransform: vi.fn(), clearRect: vi.fn(), fillRect: vi.fn(),
      beginPath: vi.fn(), rect: vi.fn(), clip: vi.fn(), translate: vi.fn(),
      measureText: (text: string) => ({ width: text.length * 14 }), fillText,
    } as unknown as LayerCanvasContext
    const renderer = createLayerCanvasRenderer(context, scene, { image: () => undefined })
    renderer.draw(30)
    const first = fillText.mock.calls.slice()
    expect(first.map(call => call[0])).toContain('e\u0301')
    expect(first.map(call => call[0])).toContain('👍🏽')
    renderer.draw(100)
    fillText.mockClear()
    renderer.draw(30)
    expect(fillText.mock.calls).toEqual(first)
    renderer.dispose()
  })

  test('shares drawable order, grouped transforms, timing overrides, image availability, and wipe clipping with hit geometry', () => {
    const output = { ...DEFAULT_OUTPUT, width: 1920, height: 1080 }
    const group: LayerGroup = { id: 'preset', name: 'Preset', styleId: 'caption-news', presentation: 'grouped',
      start: 0, end: 100, x: 0, y: 0, scale: 2, opacity: 1, hidden: false }
    const underneath = { ...makeLayer('shape', 'visible-underneath', 0, 100), x: .1, y: .1, width: .8, height: .8 }
    const child = { ...makeLayer('shape', 'headline', 0, 100), groupId: group.id, x: .2, y: .25, width: .5, height: .3 }
    const wipe = { ...makeLayer('effect', 'wipe', 0, 100), effect: 'wipe' as const, targetId: child.id, intensity: 1 }
    const unavailable = { ...makeLayer('image', 'photo', 0, 100), assetId: 'photo', x: .4, y: .1, width: .2, height: .2 }
    const hiddenTop = { ...makeLayer('shape', 'hidden-top', 0, 100), hidden: true }
    const scene = { ...createComposition(output), layers: [underneath, child, wipe, unavailable, hiddenTop], groups: [group] }
    const hits = canvasLayerGeometry(scene, 0, { hasImage: () => false })
    expect(hits.map(hit => hit.id)).toEqual(['visible-underneath'])

    const movedWipe = { id: 'wipe', start: 1, end: 100 }
    const timed = canvasLayerGeometry(scene, 0, { timing: [movedWipe], hasImage: () => false })
    expect(timed.find(hit => hit.id === 'headline')).toMatchObject({ groupId: 'preset', parentScale: 2 })
    expect(timed.find(hit => hit.id === 'photo')).toBeUndefined()
  })

  test('returns clipped effect bounds and applies transient position without mutating the scene', () => {
    const target = { ...makeLayer('shape', 'target', 0, 100), x: .2, y: .2, width: .5, height: .5 }
    const cover = { ...makeLayer('shape', 'under', 0, 100), x: 0, y: 0, width: 1, height: 1 }
    const wipe = { ...makeLayer('effect', 'wipe', 0, 100), effect: 'wipe' as const, targetId: 'target', intensity: 1 }
    const scene = { ...createComposition({ ...DEFAULT_OUTPUT, width: 1920, height: 1080 }), layers: [cover, target, wipe] }
    const clipped = canvasLayerGeometry(scene, 50, { hasImage: () => true })
    const original = canvasLayerGeometry(scene, 50, { timing: { id: 'wipe', start: 100, end: 101 }, hasImage: () => true })
    expect(clipped.find(hit => hit.id === 'target')!.bounds.width).toBeLessThan(original.find(hit => hit.id === 'target')!.bounds.width)
    expect(clipped.find(hit => hit.id === 'target')!.bounds.width).toBeCloseTo(960 * (1 - (1 - 50 / 99) ** 3))
    const moved = canvasLayerGeometry(scene, 50, { position: { id: 'target', x: .3, y: .4 }, hasImage: () => true })
    expect(moved.find(hit => hit.id === 'target')!.bounds.x).toBeGreaterThan(clipped.find(hit => hit.id === 'target')!.bounds.x)
    expect(scene.layers[1]!.x).toBe(.2)
  })

  test('renderer position overrides are transient and leave the default draw path unchanged', () => {
    const layer = { ...makeLayer('shape', 'target', 0, 100), x: .25, y: .3 }
    const scene = { ...createComposition({ ...DEFAULT_OUTPUT, width: 1920, height: 1080 }), layers: [layer] }
    const translate = vi.fn()
    const context = {
      canvas: { width: scene.output.width, height: scene.output.height }, save: vi.fn(), restore: vi.fn(),
      setTransform: vi.fn(), fillRect: vi.fn(), translate,
    } as unknown as LayerCanvasContext
    const renderer = createLayerCanvasRenderer(context, scene, { image: () => undefined })
    renderer.draw(10)
    expect(translate).toHaveBeenCalledWith(480, 324)
    translate.mockClear()
    renderer.draw(10, undefined, { id: layer.id, x: .5, y: .5 })
    expect(translate).toHaveBeenCalledWith(960, 540)
    expect(scene.layers[0]).toMatchObject({ x: .25, y: .3 })
    renderer.dispose()
  })

  test('clears the canvas for clip overlays and keeps the default composition background', () => {
    const scene = createComposition(DEFAULT_OUTPUT)
    const clearRect = vi.fn(), fillRect = vi.fn()
    const context = {
      canvas: { width: scene.output.width, height: scene.output.height },
      save: vi.fn(), restore: vi.fn(), setTransform: vi.fn(), clearRect, fillRect,
    } as unknown as LayerCanvasContext

    createLayerCanvasRenderer(context, scene, { image: () => undefined }, { transparent: true }).draw(10)
    expect(clearRect).toHaveBeenCalledWith(0, 0, scene.output.width, scene.output.height)
    expect(fillRect).not.toHaveBeenCalled()

    createLayerCanvasRenderer(context, scene, { image: () => undefined }).draw(10)
    expect(fillRect).toHaveBeenCalledWith(0, 0, scene.output.width, scene.output.height)
  })

  test('particles loop by frame and keep the same positions after seeking', () => {
    const particles = { ...makeLayer('effect', 'sparks', 10, 139), effect: 'particles', targetId: null }
    const scene = parseComposition({ ...createComposition(DEFAULT_OUTPUT), layers: [particles] })
    const arc = vi.fn()
    const context = {
      canvas: { width: scene.output.width, height: scene.output.height },
      save: vi.fn(), restore: vi.fn(), setTransform: vi.fn(), fillRect: vi.fn(),
      translate: vi.fn(), beginPath: vi.fn(), arc, fill: vi.fn(),
    } as unknown as LayerCanvasContext
    const renderer = createLayerCanvasRenderer(context, scene, { image: () => undefined })
    const sample = (frame: number) => {
      arc.mockClear()
      renderer.draw(frame)
      return [...arc.mock.calls]
    }

    const first = sample(25)
    expect(first.length).toBeGreaterThan(0)
    expect(sample(26)).not.toEqual(first)
    expect(sample(25 + Math.round(scene.output.fps * 2.4))).toEqual(first)
    expect(sample(10)).toEqual([])
    expect(sample(139)).toEqual([])
    expect(sample(25)).toEqual(first)
  })
})
