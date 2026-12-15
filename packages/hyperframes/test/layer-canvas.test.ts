import { describe, expect, test, vi } from 'vitest'
import { activeLayerImageIds, createLayerCanvasRenderer, type LayerCanvasContext } from '../src/layer-canvas'
import { createComposition, makeLayer, type LayerGroup } from '../src/layers'
import { DEFAULT_OUTPUT } from '../src/contracts'

describe('canvas layer frames', () => {
  test('loads only visible images and intersects group timing with a trim preview', () => {
    const group: LayerGroup = { id: 'group', name: 'Group', styleId: 'caption-news', presentation: 'grouped', start: 20, end: 60, x: 0, y: 0, scale: 1, opacity: 1, hidden: false }
    const image = { ...makeLayer('image', 'image', 30, 90), assetId: 'photo', groupId: group.id }
    const scene = { ...createComposition(DEFAULT_OUTPUT), layers: [image, makeLayer('image', 'empty', 0, 90)], groups: [group] }
    expect(activeLayerImageIds(scene, 29)).toEqual([])
    expect(activeLayerImageIds(scene, 30)).toEqual(['photo'])
    expect(activeLayerImageIds(scene, 60)).toEqual([])
    expect(activeLayerImageIds(scene, 45, { id: 'image', start: 50, end: 90 })).toEqual([])
    expect(activeLayerImageIds({ ...scene, groups: [{ ...group, hidden: true }] }, 30)).toEqual([])
  })

  test('keeps animated graphemes together and samples the same frame after a seek', () => {
    const headline = { ...makeLayer('text', 'headline', 0, 120), text: 'Cafe\u0301 👍🏽' }
    const rise = { ...makeLayer('effect', 'rise', 0, 90), effect: 'rise' as const, targetId: 'headline' }
    const scene = { ...createComposition(DEFAULT_OUTPUT), layers: [headline, rise] }
    const fillText = vi.fn()
    const context = {
      canvas: { width: scene.output.width, height: scene.output.height },
      save: vi.fn(), restore: vi.fn(), setTransform: vi.fn(), clearRect: vi.fn(), fillRect: vi.fn(),
      beginPath: vi.fn(), rect: vi.fn(), clip: vi.fn(), translate: vi.fn(),
      measureText: (text: string) => ({ width: text.length * 14 }), fillText,
    } as unknown as LayerCanvasContext
    const renderer = createLayerCanvasRenderer(context, scene, { image: () => undefined })
    renderer.draw(30)
    const first = fillText.mock.calls.slice()
    expect(first.map(call => call[0])).toContain('e\u0301')
    expect(first.map(call => call[0])).toContain('👍🏽')
    renderer.draw(100)
    fillText.mockClear()
    renderer.draw(30)
    expect(fillText.mock.calls).toEqual(first)
    renderer.dispose()
  })
})
