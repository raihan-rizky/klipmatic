import { expect, test } from 'vitest'
import { mintPreviewCapability, verifyPreviewCapability, requireSeparatePreviewOrigin } from '../src/previewCapability'
import { readPreviewStatus } from '../src/previewMessages'

const secret = 'a-private-test-key-with-at-least-32-characters'
const scope = { projectId: 'ae5531c7-ddc4-4bbc-9825-d76f90a9b402', revisionId: '305d892d-0804-4015-a75a-73d544cf92d4', sourceHash: 'a'.repeat(64), parentOrigin: 'https://app.example.test', nonce: 'b'.repeat(32) }

test('a newly issued preview tolerates a gateway clock slightly behind the app', () => {
  const issuedAt = 100000
  const token = mintPreviewCapability(scope, secret, issuedAt)
  expect(verifyPreviewCapability(token, secret, issuedAt - 1000)).toMatchObject(scope)
  expect(() => verifyPreviewCapability(token, secret, issuedAt - 30001)).toThrow()
})

test('preview capabilities expire and cannot be changed to another revision', () => {
  const token = mintPreviewCapability(scope, secret, 1000)
  expect(verifyPreviewCapability(token, secret, 1100)).toMatchObject(scope)
  expect(() => verifyPreviewCapability(token, secret, 301001)).toThrow()
  expect(() => verifyPreviewCapability(token, secret + 'changed', 1100)).toThrow()
  const [body, signature] = token.split('.')
  const changed = JSON.parse(Buffer.from(body!, 'base64url').toString())
  changed.revisionId = '03be4f85-1631-4a3a-86f9-cb5ba0e52e61'
  expect(() => verifyPreviewCapability(Buffer.from(JSON.stringify(changed)).toString('base64url') + '.' + signature, secret, 1100)).toThrow()
})

test('source previews require a separate cookie-free hostname', () => {
  expect(() => requireSeparatePreviewOrigin('https://app.example.test:9001', 'https://app.example.test')).toThrow()
  expect(() => requireSeparatePreviewOrigin('https://preview.example.test/path', 'https://app.example.test')).toThrow()
  expect(requireSeparatePreviewOrigin('http://localhost:9021', 'http://127.0.0.1:3000')).toBe('http://localhost:9021')
})

test('opaque frame status requires the actual window, nonce and bounded values', () => {
  const frame = {} as Window
  const data = { type: 'hf:status', nonce: scope.nonce, currentTime: 1, duration: 15, ready: true, playing: false }
  const message = { source: frame, origin: 'null', data }
  expect(readPreviewStatus(message, frame, scope.nonce)).toEqual(data)
  expect(readPreviewStatus({ ...message, source: {} as Window }, frame, scope.nonce)).toBeNull()
  expect(readPreviewStatus(message, frame, 'c'.repeat(32))).toBeNull()
  expect(readPreviewStatus({ ...message, data: { ...data, currentTime: Infinity } }, frame, scope.nonce)).toBeNull()
  expect(readPreviewStatus({ ...message, data: { ...data, type: 'execute', html: '<script />' } }, frame, scope.nonce)).toBeNull()
})
