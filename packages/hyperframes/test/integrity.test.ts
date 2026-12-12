import { expect, test } from 'vitest'
import { bundleHash, sha256, verifyBundle } from '../src/server'
import { DEFAULT_OUTPUT } from '../src/contracts'

test('a modified image is rejected even when its manifest has a valid hash shape', () => {
  const bytes = Buffer.from([137,80,78,71,13,10,26,10])
  const bundle = { version: 1, output: DEFAULT_OUTPUT, files: { 'index.html': '<html></html>' }, assets: [{ path: 'assets/image.png', mimeType: 'image/png', sha256: sha256(bytes), base64: bytes.toString('base64') }] }
  expect(verifyBundle(bundle).assets).toHaveLength(1)
  expect(() => verifyBundle({ ...bundle, assets: [{ ...bundle.assets[0], base64: Buffer.concat([bytes, Buffer.from('changed')]).toString('base64') }] })).toThrow('checksum')
})

test('source identity does not depend on source object insertion order', () => {
  const bundle = verifyBundle({ version: 1, output: DEFAULT_OUTPUT, files: { 'index.html': '<html></html>', 'styles/main.css': 'body{}' }, assets: [] })
  expect(bundleHash(bundle)).toEqual(bundleHash({ ...bundle, files: { 'styles/main.css': 'body{}', 'index.html': '<html></html>' } }))
  expect(bundleHash(bundle)).not.toEqual(bundleHash({ ...bundle, output: { ...DEFAULT_OUTPUT, duration: 10 } }))
})
