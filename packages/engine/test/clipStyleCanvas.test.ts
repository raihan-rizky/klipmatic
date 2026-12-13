import { expect, test, vi } from 'vitest'
import { clipStyleAperture, clipStyleTimecode, containInAperture, createClipStyle, DEFAULT_EDIT_SPEC, drawTimelineComposite } from '../src'

test('fits landscape footage inside the browser frame in a vertical clip', () => {
  const viewport = clipStyleAperture('device-browser', 1080, 1920)
  const picture = containInAperture(viewport, 1920, 1080)
  expect(viewport.x).toBeGreaterThan(0)
  expect(viewport.y).toBeGreaterThan(0)
  expect(picture.x).toBeGreaterThanOrEqual(viewport.x)
  expect(picture.y).toBeGreaterThanOrEqual(viewport.y)
  expect(picture.x + picture.width).toBeLessThanOrEqual(viewport.x + viewport.width)
  expect(picture.y + picture.height).toBeLessThanOrEqual(viewport.y + viewport.height)
  expect(picture.width / picture.height).toBeCloseTo(16 / 9)
})

test('makes room for phone chrome on a landscape output', () => {
  const viewport = clipStyleAperture('device-phone', 1920, 1080)
  expect(viewport.width / viewport.height).toBeCloseTo(9 / 16)
  expect(viewport.y).toBeGreaterThan(0)
  expect(viewport.y + viewport.height).toBeLessThan(1080)
  expect(viewport.x + viewport.width / 2).toBeCloseTo(960)
})

test('keeps all source edges inside the phone mask and below its notch in fit mode', () => {
  const drawImage = vi.fn<(...args: unknown[]) => void>()
  const context = {
    drawImage, save: vi.fn(), restore: vi.fn(), fillRect: vi.fn(), beginPath: vi.fn(),
    roundRect: vi.fn(), clip: vi.fn(), fill: vi.fn(), stroke: vi.fn(),
  } as unknown as CanvasRenderingContext2D
  const media = { width: 1080, height: 1920 } as HTMLCanvasElement
  drawTimelineComposite(context, [{ clipId: 'main', media, order: 0, opacity: 1, primary: true }],
    DEFAULT_EDIT_SPEC, [], 0, undefined, {
      style: { ...createClipStyle(null, ''), frameId: 'device-phone' },
      time: 0, zoom: 1, frameMotion: 0, grainPhase: 0,
      hook: { opacity: 0, reveal: 0, offset: 0 }, speaker: { reveal: 0 }, words: new Map(),
    })
  const screen = clipStyleAperture('device-phone', 1080, 1920)
  const [, x, y, width, height] = drawImage.mock.calls[0] as [unknown, number, number, number, number]
  const bezelClearance = 0.022 * 1080
  expect(y).toBeGreaterThanOrEqual(screen.y + bezelClearance)
  expect(x).toBeGreaterThanOrEqual(screen.x + bezelClearance)
  expect(width / height).toBeCloseTo(9 / 16)
})

test('uses edited output time after seeking backward from a late clip frame', () => {
  expect(clipStyleTimecode(72 + 12 / 30, 30)).toBe('01:12:12')
  expect(clipStyleTimecode(1, 30)).toBe('00:01:00')
})

test.each([0.30, 0.52])('keeps the hook and speaker label clear of captions at %s', positionY => {
  const fillRect = vi.fn<(...args: number[]) => void>()
  const roundRect = vi.fn<(...args: number[]) => void>()
  const context = {
    save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(), fill: vi.fn(),
    fillRect, roundRect, fillText: vi.fn(), rect: vi.fn(), clip: vi.fn(),
    measureText: (text: string) => ({ width: text.length * 36 }),
  } as unknown as CanvasRenderingContext2D
  const spec = {
    ...DEFAULT_EDIT_SPEC,
    output: { ...DEFAULT_EDIT_SPEC.output, width: 1920 as const, height: 1080 as const },
    captions: { ...DEFAULT_EDIT_SPEC.captions, positionY },
  }
  drawTimelineComposite(context, [], spec, [{ text: 'Caption', start: 0, end: 1 }], 0.5, undefined, {
    style: {
      ...createClipStyle(null, 'The opening hook is long enough to occupy two lines'),
      speaker: { name: 'Speaker', role: 'Role', start: 0, duration: 3 },
    },
    time: 0.5, zoom: 1, frameMotion: 0, grainPhase: 0,
    hook: { opacity: 1, reveal: 1, offset: 0 }, speaker: { reveal: 1 }, words: new Map(),
  })
  const [, captionTop, , captionHeight] = fillRect.mock.calls[1]!
  const [, hookTop, , hookHeight] = roundRect.mock.calls[0]!
  const [, labelTop, , labelHeight] = fillRect.mock.calls[2]!
  for (const [top, height] of [[hookTop!, hookHeight!], [labelTop!, labelHeight!]] as const) {
    expect(top + height < captionTop! || top > captionTop! + captionHeight!).toBe(true)
  }
})
