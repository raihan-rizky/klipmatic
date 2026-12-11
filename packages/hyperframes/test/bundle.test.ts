import { describe, expect, test } from 'vitest'
import { validateBundle, validateOutput } from '../src/bundle'

const entry = '<!doctype html><html><body><div id="main" data-composition-id="main" data-width="1080" data-height="1080" data-duration="15"></div></body></html>'
const bundle = () => ({ version: 1, files: { 'index.html': entry }, assets: [], output: { width: 1080, height: 1080, fps: 30, duration: 15 } })

describe('composition boundary', () => {
  test('preserves a valid square composition and its output contract', () => {
    const result = validateBundle(bundle())
    expect(result.output).toEqual({ width: 1080, height: 1080, fps: 30, duration: 15 })
    expect(result.files['index.html']).toBe(entry)
  })

  test.each(['../index.html', '/index.html', 'C:/index.html', 'compositions/../../index.html', 'compositions\\intro.html', 'compositions/%2e%2e/x.html', 'compositions/a.html?x', 'compositions/a.html#x', 'compositions/CON.html', 'compositions/a:stream.html'])('rejects unsafe file path %s', (path) => {
    expect(() => validateBundle({ ...bundle(), files: { 'index.html': entry, [path]: '<template></template>' } })).toThrow()
  })

  test('rejects filenames that collide on a Windows filesystem', () => {
    expect(() => validateBundle({ ...bundle(), files: { 'index.html': entry, 'compositions/Intro.html': '<template></template>', 'compositions/intro.html': '<template></template>' } })).toThrow()
  })

  test('rejects packages and model-provided runtime files', () => {
    for (const path of ['package.json', 'node_modules/x.js', 'runtime/gsap.min.js', '.env', 'scripts/install.sh']) {
      expect(() => validateBundle({ ...bundle(), files: { 'index.html': entry, [path]: '{}' } })).toThrow()
    }
  })

  test('requires an entry point and bounds generated text', () => {
    expect(() => validateBundle({ ...bundle(), files: {} })).toThrow()
    expect(() => validateBundle({ ...bundle(), files: { 'index.html': 'x'.repeat(256 * 1024 + 1) } })).toThrow()
  })

  test('rejects unsupported output instead of silently changing it', () => {
    for (const patch of [{ width: 1921 }, { duration: 11 }, { fps: 60 }, { height: 720 }, { width: '1080' }]) {
      expect(() => validateOutput({ ...bundle().output, ...patch })).toThrow()
    }
    expect(validateOutput({ width: 1920, height: 1080, duration: 30, fps: 30 })).toEqual({ width: 1920, height: 1080, duration: 30, fps: 30 })
  })

  test('rejects executable or malformed input assets', () => {
    const image = { path: 'assets/logo.png', mimeType: 'image/png', sha256: '0'.repeat(64), base64: 'aGVsbG8=' }
    expect(() => validateBundle({ ...bundle(), assets: [{ ...image, path: '../logo.png' }] })).toThrow()
    expect(() => validateBundle({ ...bundle(), assets: [{ ...image, mimeType: 'text/html' }] })).toThrow()
    expect(() => validateBundle({ ...bundle(), assets: [{ ...image, base64: '<script>' }] })).toThrow()
    expect(() => validateBundle({ ...bundle(), assets: Array.from({ length: 6 }, (_, i) => ({ ...image, path: `assets/${i}.png` })) })).toThrow()
  })

  test('rejects an asset larger than the image input limit', () => {
    expect(() => validateBundle({ ...bundle(), assets: [{ path: 'assets/large.png', mimeType: 'image/png', sha256: '0'.repeat(64), base64: 'AAAA'.repeat(Math.ceil(10 * 1024 * 1024 / 3) + 1) }] })).toThrow()
  })
})
