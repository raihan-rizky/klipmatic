import { expect, test, vi } from 'vitest'
import {
  createDefaultEditSpecV3,
  createClipStyle,
  drawTimelineComposite,
  type ClipStyleFrame,
  type ClipVideoLookId,
  type ClipStylePresetId,
  type DrawableMedia,
} from '../src'

function mockContext() {
  return {
    save: vi.fn(),
    restore: vi.fn(),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    roundRect: vi.fn(),
    fill: vi.fn(),
    translate: vi.fn(),
    drawImage: vi.fn(),
    fillText: vi.fn(),
    strokeText: vi.fn(),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    measureText: vi.fn(() => ({ width: 10 })),
    fillStyle: '',
    font: '',
    textBaseline: 'alphabetic',
    textAlign: 'start',
    globalAlpha: 1,
  } as unknown as CanvasRenderingContext2D
}

const spec = {
  ...createDefaultEditSpecV3({
    sourceId: 'source',
    candidateAssetId: 'candidate',
    candidateDuration: 10,
    assets: {
      candidate: {
        id: 'candidate',
        mediaType: 'video',
        duration: 10,
        width: 1920,
        height: 1080,
        hasAudio: true,
      },
    },
  }),
  output: { width: 1080, height: 1920, frameRate: 30 } as const,
}

test('non-primary visual uses contain math inside its transform box', () => {
  const context = mockContext()
  const media = { width: 400, height: 200 } as CanvasImageSource & DrawableMedia

  drawTimelineComposite(context, [{
    clipId: 'overlay',
    media,
    order: 1,
    transform: { x: 0.1, y: 0.2, width: 0.5, height: 0.5 },
    opacity: 0.75,
    primary: false,
  }], spec, [], 0)

  expect(context.drawImage).toHaveBeenCalledWith(
    media,
    0,
    0,
    400,
    200,
    108,
    729,
    540,
    270,
  )
  expect(context.save).toHaveBeenCalledTimes(2)
  expect(context.restore).toHaveBeenCalledTimes(2)
})

test('primary visual keeps full-canvas crop behavior', () => {
  const context = mockContext()
  const media = { videoWidth: 1920, videoHeight: 1080 } as CanvasImageSource & DrawableMedia

  drawTimelineComposite(context, [{
    clipId: 'primary',
    media,
    order: 0,
    transform: { x: 0.2, y: 0.2, width: 0.4, height: 0.4 },
    opacity: 1,
    primary: true,
  }], spec, [], 0)

  expect(context.drawImage).toHaveBeenCalledWith(
    media,
    expect.any(Number),
    expect.any(Number),
    expect.any(Number),
    expect.any(Number),
    0,
    0,
    1080,
    1920,
  )
})

test('applies transition opacity and dip black below captions', () => {
  const context = mockContext()
  const alphaValues: number[] = []
  Object.defineProperty(context, 'globalAlpha', {
    configurable: true,
    get: () => alphaValues.at(-1) ?? 1,
    set: (value: number) => alphaValues.push(value),
  })
  const media = { width: 400, height: 200 } as CanvasImageSource & DrawableMedia

  drawTimelineComposite(context, [
    { clipId: 'a', media, order: 0, opacity: 1, primary: true },
    { clipId: 'b', media, order: 0, opacity: 1, primary: true },
  ], spec, [{ text: 'caption', start: 0, end: 1 }], 0.5, {
    opacityByClipId: { a: 0.25, b: 0.5 },
    blackOpacity: 0.8,
  })

  expect(alphaValues).toEqual(expect.arrayContaining([0.25, 0.5, 0.8]))
  expect(context.drawImage).toHaveBeenCalledTimes(2)
  expect(vi.mocked(context.fillText).mock.invocationCallOrder[0]).toBeGreaterThan(
    vi.mocked(context.fillRect).mock.invocationCallOrder[1]!,
  )
})

test.each(['cover', 'contain'] as const)('draws the positioned primary video above a background in %s mode', fit => {
  const ctx = mockContext()
  const video = { width: 1920, height: 1080 } as CanvasImageSource & DrawableMedia
  const background = { width: 1080, height: 1920 } as CanvasImageSource & DrawableMedia
  const transform = { x: 0, y: 0, width: 1, height: .31640625 }
  drawTimelineComposite(ctx, [
    { clipId: 'video', media: video, primary: true, fit, transform, opacity: 1, order: 1 },
    { clipId: 'bg', media: background, primary: false, transform: { ...transform, height: 1 }, opacity: 1, order: 0 },
  ], spec, [], 0)
  expect(vi.mocked(ctx.drawImage).mock.calls[0]?.[0]).toBe(background)
  expect(ctx.drawImage).toHaveBeenLastCalledWith(video, 0, 0, 1920, 1080, 0, 0, 1080, 607.5)
})

test('an appended landscape render fits the portrait primary track without cropping', () => {
  const context = mockContext()
  const media = { videoWidth: 1920, videoHeight: 1080 } as CanvasImageSource & DrawableMedia
  drawTimelineComposite(context, [{ clipId: 'generated', media, order: 0, opacity: 1, primary: true, fit: 'contain', transform: { x: 0, y: (1 - 0.31640625) / 2, width: 1, height: 0.31640625 } }], spec, [], 0)
  expect(context.drawImage).toHaveBeenCalledWith(media, 0, 0, 1920, 1080, 0, 656.25, 1080, 607.5)
})

test.each([undefined, 'word-highlight', 'karaoke-pop', 'editorial-quote'] satisfies Array<ClipStylePresetId | undefined>)(
  'wraps long caption phrases within the portrait frame with preset %s',
  (preset) => {
    const context = mockContext()
    const measure = (text: string) => Array.from(text).length * Number(context.font.match(/([\d.]+)px/)?.[1] ?? 1) * 0.55
    vi.mocked(context.measureText).mockImplementation(text => ({ width: measure(text) }) as TextMetrics)
    const positions: Array<{ left: number; right: number; y: number; text: string }> = []
    vi.mocked(context.fillText).mockImplementation((text, x, y) => positions.push({ left: x, right: x + measure(text), y, text }))
    const words = ['Demokrasi', 'pertanggungjawaban', 'konstitusional', 'kelompok'].map((text, index) => ({
      text, start: index * 0.4, end: (index + 1) * 0.4,
    }))
    const edit = {
      ...spec,
      captions: {
        ...spec.captions, fontSize: 140, positionX: 0.95, positionY: 0.95,
        wrap: { width: 0.77, lines: 3 }, fontFamily: '"Playfair Display", Georgia, serif',
      },
    }
    drawTimelineComposite(context, [], edit, words, 0.5, undefined, preset ? {
      style: createClipStyle(preset, ''), time: 0.5, zoom: 1, frameMotion: 0, grainPhase: 0,
      hook: { opacity: 0, reveal: 0, offset: 0 }, speaker: { reveal: 0 }, words: new Map(),
    } : undefined)
    expect(positions.map(item => item.text).join('')).toBe(words.map(word => word.text).join(''))
    expect(new Set(positions.map(item => item.y)).size).toBe(3)
    expect(positions.every(item => item.left >= 0 && item.right <= 1080 && item.y > 0 && item.y < 1920)).toBe(true)
    expect(context.font).toContain('"Playfair Display"')
  },
)

const captionWords = ['Tiga', 'langkah', 'untuk', 'memulai', 'podcast🎙️'].map((text, index) => ({
  text, start: index * .4, end: (index + 1) * .4,
}))

test.each(['violet-marker', 'neon-punch', 'gold-serif'] as const)(
  'fits every glyph and the background inside the visible footage with %s', preset => {
    const context = mockContext()
    const pixels = () => Number(context.font.match(/([\d.]+)px/)?.[1] ?? 1)
    const measure = (text: string) => {
      const size = pixels()
      const width = Array.from(text).length * size * .56
      return { width, actualBoundingBoxLeft: size * .09, actualBoundingBoxRight: width + size * .11,
        actualBoundingBoxAscent: size * .81, actualBoundingBoxDescent: size * .26 } as TextMetrics
    }
    vi.mocked(context.measureText).mockImplementation(measure)
    const ink: Array<{ left: number; right: number; top: number; bottom: number; text: string; font: string }> = []
    vi.mocked(context.fillText).mockImplementation((text, x, y) => {
      const metrics = measure(text)
      ink.push({ text, font: context.font, left: x - metrics.actualBoundingBoxLeft, right: x + metrics.actualBoundingBoxRight,
        top: y - metrics.actualBoundingBoxAscent, bottom: y + metrics.actualBoundingBoxDescent })
    })
    const picture = { width: 3200, height: 400 } as HTMLCanvasElement
    const layer = { clipId: 'main', media: picture, order: 1, opacity: 1, primary: true, fit: 'contain' as const,
      transform: { x: -.15, y: .03, width: .8, height: .18 } }
    const edit = { ...spec, captions: { ...spec.captions, fontSize: 140, positionX: .95, positionY: .95 } }
    const result = drawTimelineComposite(context, [layer, { ...layer, primary: false, order: 2, clipId: 'sticker' }],
      edit, captionWords, 1.75, undefined, {
        style: { ...createClipStyle(preset, ''), captionMotion: false }, time: 1.75,
        zoom: 1, frameMotion: 0, grainPhase: 0, hook: { opacity: 0, reveal: 0, offset: 0 },
        speaker: { reveal: 0 }, words: new Map(),
      })
    const [x, y, width, height] = vi.mocked(context.drawImage).mock.calls[0]!.slice(-4) as number[]
    const area = result!.area
    expect(x).toBeLessThan(0)
    expect(area).toEqual({ x: 0, y, width: x! + width!, height })
    const box = result!.box
    expect(box.x).toBeGreaterThanOrEqual(area.x)
    expect(box.y).toBeGreaterThanOrEqual(area.y)
    expect(box.x + box.width).toBeLessThanOrEqual(area.x + area.width)
    expect(box.y + box.height).toBeLessThanOrEqual(area.y + area.height)
    expect(ink.map(item => item.text).join('').toLowerCase()).toBe(captionWords.map(word => word.text).join('').toLowerCase())
    for (const word of ink) {
      expect(word.left).toBeGreaterThanOrEqual(box.x)
      expect(word.right).toBeLessThanOrEqual(box.x + box.width)
      expect(word.top).toBeGreaterThanOrEqual(box.y)
      expect(word.bottom).toBeLessThanOrEqual(box.y + box.height)
    }
    if (preset === 'gold-serif') expect(ink.at(-1)?.font).toMatch(/italic.*Playfair/)
    if (preset === 'neon-punch') {
      expect(ink.at(-1)?.text).toBe('PODCAST🎙️')
      expect(context.createLinearGradient).toHaveBeenCalled()
    }
    if (preset === 'violet-marker') expect(context.roundRect).toHaveBeenCalledTimes(2)
  },
)

test('keeps captions on top-aligned landscape footage and allows canvas positioning when auto-fit is off', () => {
  const layer = { clipId: 'main', media: { width: 1920, height: 1080 } as HTMLCanvasElement, order: 0, opacity: 1,
    primary: true, fit: 'contain' as const, transform: { x: 0, y: 0, width: 1, height: .31640625 } }
  const auto = drawTimelineComposite(mockContext(), [layer], spec, captionWords, .2)!
  expect(auto.area).toEqual({ x: 0, y: 0, width: 1080, height: 607.5 })
  expect(auto.box.y + auto.box.height).toBeLessThan(607.5)
  const manual = drawTimelineComposite(mockContext(), [layer], {
    ...spec, captions: { ...spec.captions, fitToVideo: false },
  }, captionWords, .2)!
  expect(manual.box.y).toBeGreaterThan(607.5)
  expect(drawTimelineComposite(mockContext(), [{ ...layer, transform: { ...layer.transform, x: 1.1 } }],
    spec, captionWords, .2)).toBeNull()
})

test('keeps a trailing connector in the caption and emphasizes the preceding word', () => {
  const context = mockContext()
  const words = ['Mulai', 'rekaman', 'dengan…'].map((text, i) => ({ text, start: i, end: i + 1 }))
  drawTimelineComposite(context, [], spec, words, 1.2, undefined, {
    style: createClipStyle('neon-punch', ''), time: 1.2,
    zoom: 1, frameMotion: 0, grainPhase: 0, hook: { opacity: 0, reveal: 0, offset: 0 },
    speaker: { reveal: 0 }, words: new Map(),
  })
  expect(vi.mocked(context.fillText).mock.calls.map(([text]) => text)).toEqual(['Mulai', 'REKAMAN', 'dengan…'])
})

function lookFrame(lookId: ClipVideoLookId, index = 0): ClipStyleFrame {
  return { style: { ...createClipStyle(null, ''), lookId }, time: 1, zoom: 1, frameMotion: 0, grainPhase: 0,
    beat: { index, elapsed: .12, phase: .15 }, hook: { opacity: 0, reveal: 0, offset: 0 },
    speaker: { reveal: 0 }, words: new Map() }
}

test.each([['studio-stack', 2], ['neon-cut', 1], ['film-strip', 3]] as const)(
  'renders %s onto the footage with captions off and keeps overlay tracks above it', (id, passes) => {
    const media = { width: 1920, height: 1080 } as HTMLCanvasElement
    const sticker = { width: 200, height: 200 } as HTMLCanvasElement
    const ctx = mockContext()
    const primary = { clipId: 'main', media, order: 1, opacity: 1, primary: true }
    drawTimelineComposite(ctx, [primary, { ...primary, clipId: 'sticker', media: sticker, order: 2, primary: false }],
      { ...spec, captions: { ...spec.captions, enabled: false } }, captionWords, .2, undefined, lookFrame(id))
    const calls = vi.mocked(ctx.drawImage).mock.calls
    expect(calls.filter(([image]) => image === media)).toHaveLength(passes)
    expect(calls.at(-1)?.[0]).toBe(sticker)
    expect(ctx.fillText).not.toHaveBeenCalled()
    const hero = calls[passes - 1]!.slice(-4) as number[]
    expect(hero[0]).toBeGreaterThan(0)
    expect(hero[2]).toBeLessThan(spec.output.width)
  },
)

test('fits captions into the lead panel and keeps a static neon look independent of the beat', () => {
  const media = { width: 1920, height: 1080 } as HTMLCanvasElement
  const layer = { clipId: 'main', media, order: 0, opacity: 1, primary: true, fit: 'contain' as const,
    transform: { x: .1, y: .04, width: .8, height: .4 } }
  const render = (index: number, moving: boolean) => {
    const ctx = mockContext()
    const frame = lookFrame('neon-cut', index)
    frame.style.lookMotion = moving
    const placement = drawTimelineComposite(ctx, [layer], spec, captionWords, .6, undefined, frame)!
    const rect = vi.mocked(ctx.drawImage).mock.calls[0]!.slice(-4)
    expect(rect).toEqual([placement.area.x, placement.area.y, placement.area.width, placement.area.height]
      .map(value => expect.closeTo(value, 8)))
    expect(placement.box.y + placement.box.height).toBeLessThan(placement.area.y + placement.area.height)
    return rect
  }
  expect(render(0, true)).not.toEqual(render(1, true))
  expect(render(0, false)).toEqual(render(1, false))
})
