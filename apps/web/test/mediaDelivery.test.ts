import { afterEach, expect, test, vi } from 'vitest'
vi.mock('../lib/r2', () => ({ signedR2Get: vi.fn(async () => 'https://storage.test/object') }))
import { deliverMedia } from '../lib/mediaDelivery'

const object = { key: 'private/video.mp4', bytes: 1000, mimeType: 'video/mp4' }
afterEach(() => vi.unstubAllGlobals())

test('forwards a normalized single range and returns playable partial content', async () => {
  const fetcher = vi.fn(async (_url: string, _options?: RequestInit) => new Response(new Uint8Array(100), { status: 206, headers: { 'content-range': 'bytes 100-199/1000', 'content-length': '100' } }))
  vi.stubGlobal('fetch', fetcher)
  const result = await deliverMedia(new Request('https://app.test/video', { headers: { range: 'bytes=100-199' } }), object)
  expect(result.status).toBe(206)
  expect(result.headers.get('content-range')).toBe('bytes 100-199/1000')
  expect(result.headers.get('accept-ranges')).toBe('bytes')
  expect(new Headers(fetcher.mock.calls[0]![1]?.headers).get('range')).toBe('bytes=100-199')
  expect((await result.arrayBuffer()).byteLength).toBe(100)
})

test('rejects invalid, multiple and unsatisfiable ranges without storage access', async () => {
  const fetcher = vi.fn()
  vi.stubGlobal('fetch', fetcher)
  for (const range of ['bytes=1000-', 'bytes=2-1', 'bytes=-0', 'bytes=0-2,4-6', 'items=0-1', 'bytes=9007199254740993-']) {
    const result = await deliverMedia(new Request('https://app.test/video', { headers: { range } }), object)
    expect(result.status).toBe(416)
    expect(result.headers.get('content-range')).toBe('bytes */1000')
  }
  expect(fetcher).not.toHaveBeenCalled()
})

test('supports suffix ranges, HEAD and safe original-video downloads', async () => {
  const fetcher = vi.fn(async () => new Response(new Uint8Array(50), { status: 206, headers: { 'content-range': 'bytes 950-999/1000', 'content-length': '50' } }))
  vi.stubGlobal('fetch', fetcher)
  const result = await deliverMedia(new Request('https://app.test/video', { headers: { range: 'bytes=-50' } }), object, 'revision-1.mp4')
  expect(result.status).toBe(206)
  expect(result.headers.get('content-disposition')).toBe('attachment; filename="revision-1.mp4"')
  const head = await deliverMedia(new Request('https://app.test/video', { method: 'HEAD' }), object)
  expect(head.status).toBe(200)
  expect(head.headers.get('content-length')).toBe('1000')
  expect(await head.text()).toBe('')
  expect(fetcher).toHaveBeenCalledTimes(1)
})

test('does not mislabel full storage responses as a byte range', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array(1000))))
  await expect(deliverMedia(new Request('https://app.test/video', { headers: { range: 'bytes=0-99' } }), object)).rejects.toThrow('range')
})
