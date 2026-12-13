// @vitest-environment jsdom

import { afterEach, expect, test, vi } from 'vitest'
import { layerCommand } from '../components/hyperframes/layerEditorClient'

afterEach(() => {
  sessionStorage.clear()
  vi.unstubAllGlobals()
})

test('resending an unchanged layer prompt reuses the receipt after a lost response', async () => {
  const fetcher = vi.fn()
    .mockRejectedValueOnce(new TypeError('disconnected'))
    .mockResolvedValueOnce(Response.json({ layerId: 'accepted' }))
    .mockResolvedValueOnce(Response.json({ layerId: 'next' }))
  vi.stubGlobal('fetch', fetcher)
  const path = '/api/hyperframes/projects/test/revisions/test/layers/prompt'
  const prompt = { kind: 'text', prompt: 'Draft', frame: 12 }
  await expect(layerCommand(path, prompt)).rejects.toThrow('disconnected')
  await expect(layerCommand(path, prompt)).resolves.toEqual({ layerId: 'accepted' })
  await expect(layerCommand(path, prompt)).resolves.toEqual({ layerId: 'next' })
  const [first, retry, later] = fetcher.mock.calls.map(([, init]) => JSON.parse(init.body).requestKey)
  expect(first).toBe(retry)
  expect(later).not.toBe(first)
})
