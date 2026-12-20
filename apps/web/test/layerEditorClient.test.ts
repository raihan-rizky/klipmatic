// @vitest-environment jsdom

import { afterEach, expect, test, vi } from 'vitest'
import { applyLayerDelta, changedLayerFields, layerCommand, layerDelta } from '../components/hyperframes/layerEditorClient'
import { DEFAULT_OUTPUT } from '../../../packages/hyperframes/src/contracts'

import { applyLayerSuggestion } from '../components/hyperframes/layerTimelineState'
import { makeLayer } from '../../../packages/hyperframes/src/layers'

afterEach(() => {
  sessionStorage.clear()
  vi.unstubAllGlobals()
})

test('applies and undoes a subtitle entrance on a text layer from an older project', () => {
  const layer = makeLayer('text', 'old-caption', 0, 80)
  const old = { version: 1 as const, output: DEFAULT_OUTPUT, groups: [], layers: [layer] }
  const edited = { ...old, layers: [{ ...layer, subtitleAnimation: 'line-wipe' as const }] }
  const saved = applyLayerDelta(old, layerDelta(old, edited))
  expect(saved.layers).toEqual(edited.layers)
  expect(applyLayerDelta(saved, layerDelta(saved, old)).layers[0]).toMatchObject({ kind: 'text', subtitleAnimation: null })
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

test('checks choreography by value and keeps manual keyframes when a prompt is stale', () => {
  const before = makeLayer('action', 'action', 0, 90)
  const clean = structuredClone(before)
  expect(changedLayerFields(before, clean)).toEqual([])
  const edited = structuredClone(clean)
  edited.visual.actors[0]!.keys[1]![1] = .15
  expect(changedLayerFields(clean, edited)).toEqual(['visual'])
  const suggested = { ...clean, visual: { ...clean.visual, shot: 'detail' as const } }
  expect(applyLayerSuggestion(clean, { id: 'run', targetId: 'action', before, layer: suggested, applied: false })).toEqual(suggested)
  expect(applyLayerSuggestion(edited, { id: 'run', targetId: 'action', before, layer: suggested, applied: false })).toEqual(edited)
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
