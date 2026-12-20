import { describe, expect, it } from 'vitest'
import { modelPage, providerRoot, publicAddress } from '../lib/modelDiscovery'

describe('model discovery', () => {
  it('only connects to a public address and excludes private endpoints', () => {
    for (const ip of ['127.0.0.1','10.0.1.2','::1','::ffff:127.0.0.1','2002:7f00:1::']) expect(publicAddress(ip)).toBe(false)
    expect(publicAddress('8.8.8.8')).toBe(true)
    expect(() => providerRoot('openai_compat','http://example.test')).toThrow()
  })
  it('keeps gateway namespaces and exact case', () => {
    expect(modelPage('openai_compat', { data: [{ id: 'vendor/Example-X' }] }).models[0]?.id).toBe('vendor/Example-X')
  })
  it('filters native Gemini embedding models and follows pages', () => {
    expect(modelPage('gemini', { models: [
      { name: 'models/embed', supportedGenerationMethods: ['embedContent'] },
      { name: 'models/generate', supportedGenerationMethods: ['generateContent'] },
    ], nextPageToken: 'next' })).toMatchObject({ models: [{ id: 'generate' }], nextCursor: 'next' })
  })
  it('uses native endpoints and anthropic cursors', () => {
    expect(providerRoot('gemini', 'https://example.org')).toBe('https://generativelanguage.googleapis.com/v1beta')
    expect(modelPage('anthropic_compat', { data: [{ id: 'ABC' }], has_more: true, last_id: 'ABC' }).nextCursor).toBe('ABC')
  })
})
