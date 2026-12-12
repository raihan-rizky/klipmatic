// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest'
import { loadSegmentObjectUrl } from '../lib/segmentCache'

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

test('the editor can use downloaded media when persistent caching fails', async () => {
  vi.stubGlobal('caches', { open: async () => { throw new Error('Cache unavailable') } })
  vi.stubGlobal('fetch', vi.fn(async () => new Response('video bytes')))
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:ready') }))
  await expect(loadSegmentObjectUrl('generated-clip', '/asset')).resolves.toBe('blob:ready')
})

test('a slow cache write never holds downloaded media off the timeline', async () => {
  const put = vi.fn(() => new Promise<void>(() => {}))
  vi.stubGlobal('caches', { open: async () => ({ match: async () => undefined, put }) })
  vi.stubGlobal('fetch', vi.fn(async () => new Response('video bytes')))
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:ready') }))
  const result = await Promise.race([loadSegmentObjectUrl('generated-clip', '/asset'), new Promise(resolve => setTimeout(() => resolve('blocked'), 100))])
  expect(result).toBe('blob:ready')
})
