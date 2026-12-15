// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { createComposition, makeLayer, mergeComposition, mergeLayerOrder, parseComposition } from '../src/layers'
import { mountComposition } from '../src/layer-runtime'
import { insertLayerStyle, LAYER_STYLES } from '../src/layer-styles'
import { compileLayerBundle } from '../src/layer-bundle'
import { DEFAULT_OUTPUT } from '../src/contracts'
import { sha256 } from '../src/server'
import smokeFixture from '../../../apps/downloader/scripts/fixtures/release-smoke-scene.json'

describe('editable Hyperframes layers', () => {
  it('checksums the offline release smoke snapshot exactly as the export worker does', () => {
    const scene = parseComposition(smokeFixture.snapshot)
    expect(sha256(JSON.stringify(scene))).toBe(smokeFixture.sha256)
    expect(compileLayerBundle(scene, [], {}).assets).toEqual([])
  })

  it('validates frame boundaries and renders authored copy as text', () => {
    const scene = createComposition(DEFAULT_OUTPUT)
    scene.layers.push({ ...makeLayer('text', 'headline', 0, 450), text: '<script>example</script>' })
    const root = document.createElement('div')
    mountComposition(root, parseComposition(scene), {}).seek(12)
    expect(root.textContent).toBe('<script>example</script>')
    expect(root.querySelector('script')).toBeNull()
    expect(() => parseComposition({ ...scene, layers: [{ ...scene.layers[0], end: 451 }] })).toThrow()
    expect(() => parseComposition({ ...scene, layers: [{ ...scene.layers[0], color: 'url(https://example.com)' }] })).toThrow()
  })

  it('previews a trim without remounting layers or changing the saved timing', () => {
    const scene = createComposition(DEFAULT_OUTPUT)
    scene.layers.push(makeLayer('text', 'headline', 60, 180))
    const root = document.createElement('div')
    const player = mountComposition(root, scene, {})
    const layer = root.firstElementChild as HTMLElement
    player.seek(40)
    expect(layer.style.display).toBe('none')
    player.seek(40, { id: 'headline', start: 30, end: 180 })
    expect(layer.style.display).toBe('')
    expect(root.firstElementChild).toBe(layer)
    player.seek(40)
    expect(layer.style.display).toBe('none')
    expect(scene.layers[0]!.start).toBe(60)
  })

  it('keeps identical graphics in grouped and separate presentation and on backwards seeks', () => {
    const flat = insertLayerStyle(createComposition(DEFAULT_OUTPUT), 'caption-news', 'sample', 0, 'separate')
    const grouped = parseComposition({ ...flat, groups: flat.groups.map(group => ({ ...group, presentation: 'grouped' })) })
    const root = document.createElement('div')
    const player = mountComposition(root, flat, {})
    player.seek(32)
    const original = root.innerHTML
    player.seek(78)
    player.seek(32)
    expect(root.innerHTML).toBe(original)
    mountComposition(root, grouped, {}).seek(32)
    expect(root.innerHTML).toBe(original)
    expect(flat.layers.map(layer => layer.kind)).toContain('image')
  })

  it('ships pinned source metadata and compiles the same runtime as an isolated bundle', () => {
    expect(LAYER_STYLES.filter(style => style.repository === 'Lemo OpusCar')).toHaveLength(3)
    const scene = insertLayerStyle(createComposition(DEFAULT_OUTPUT), 'clean-bar', 'sample', 0, 'grouped')
    const bundle = compileLayerBundle(scene, [], {})
    expect(bundle.files['index.html']).toContain('data-composition-id="layered"')
    expect(bundle.files['scripts/scene.js']).toContain('window.__timelines.layered')
    expect(bundle.files['scripts/scene.js']).not.toContain('https://')
    expect(() => new Function(bundle.files['scripts/scene.js']!)).not.toThrow()
  })

  it('keeps a late layer anchored when merging an edit begun before it arrived', () => {
    const layers = ['background', 'late', 'title', 'accent'].map(id => makeLayer('text', id, 0, 300))
    expect(mergeLayerOrder(layers, ['accent', 'background', 'title']).map(layer => layer.id))
      .toEqual(['accent', 'background', 'late', 'title'])
  })

  it('removes a newly arrived child on group deletion and keeps explicitly detached children', () => {
    const grouped = insertLayerStyle(createComposition(DEFAULT_OUTPUT), 'caption-news', 'sample', 0, 'grouped')
    const detached = { ...grouped.layers[0]!, groupId: null }
    const result = mergeComposition(grouped, { changes: [{ id: detached.id, value: detached }], groups: [] })
    expect(parseComposition(result).layers).toEqual([detached])
  })

  it('resets group opacity and text animation when seeking to earlier frames', () => {
    const base = insertLayerStyle(createComposition(DEFAULT_OUTPUT), 'clean-bar', 'bar', 40, 'grouped')
    const group = base.groups[0]!
    const bounced = insertLayerStyle(base, 'bounce-in', 'bounce', 50, 'separate', group.id)
    const scene = insertLayerStyle(bounced, 'kinetic-type', 'rise', 50, 'separate', group.id)
    const root = document.createElement('div')
    const player = mountComposition(root, scene, {})
    player.seek(42)
    const earlier = root.innerHTML
    player.seek(52)
    expect(root.innerHTML).not.toBe(earlier)
    expect(root.querySelector('[data-letter]')).not.toBeNull()
    player.seek(42)
    expect(root.innerHTML).toBe(earlier)
  })
})
