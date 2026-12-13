import { expect, test } from 'vitest'
import { clipStyleAperture, clipStyleTimecode, containInAperture } from '../src'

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

test('uses edited output time after seeking backward from a late clip frame', () => {
  expect(clipStyleTimecode(72 + 12 / 30, 30)).toBe('01:12:12')
  expect(clipStyleTimecode(1, 30)).toBe('00:01:00')
})
