import { afterEach, expect, test, vi } from 'vitest'
import type { SourceBundle } from '../../../packages/hyperframes/src/contracts'
import { runRenderAttempt } from '../src/deadline'
import { rendererClient } from '../src/renderer'

afterEach(() => vi.unstubAllGlobals())

test('coordinator deadline aborts transport and waits for cleanup', async () => {
  let cleaned = false
  const pending = runRenderAttempt(10, signal => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => {
      setTimeout(() => {
        cleaned = true
        reject(signal.reason)
      }, 5)
    }, { once: true })
  }))
  await expect(pending).rejects.toMatchObject({ code: 'JOB_EXECUTION_TIMEOUT' })
  expect(cleaned).toBe(true)
  await expect(runRenderAttempt(1000, async () => 'next')).resolves.toBe('next')
})

test('a busy renderer is a capacity result and receives attempt correlation', async () => {
  const fetch = vi.fn(async () => Response.json({ code: 'RENDERER_BUSY' }, { status: 503 }))
  vi.stubGlobal('fetch', fetch)
  const id = '00000000-0000-4000-8000-000000000002'
  await expect(rendererClient('http://renderer:9020').run({} as SourceBundle, 'render', undefined, { id, attempts: 2 }))
    .rejects.toMatchObject({ code: 'RENDERER_BUSY' })
  expect(fetch).toHaveBeenCalledWith(new URL('http://renderer:9020/render'), expect.objectContaining({
    headers: expect.objectContaining({ 'x-job-id': id, 'x-job-attempt': '2' }),
    signal: expect.any(AbortSignal),
  }))
})
