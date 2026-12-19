// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { createComposition, makeLayer, mergeComposition, mergeLayerOrder, parseComposition, type Composition, type LayerGroup } from '../src/layers'
import { mountComposition } from '../src/layer-runtime'
import { insertLayerStyle, LAYER_STYLES } from '../src/layer-styles'
import { compileLayerBundle } from '../src/layer-bundle'
import { planMotion } from '../src/action-scene/motion-painter'
import { DEFAULT_OUTPUT } from '../src/contracts'
import { sha256 } from '../src/server'
import { findSceneCuts, sampleSceneTransition } from '../src/scene-transitions'
import smokeFixture from '../../../apps/downloader/scripts/fixtures/release-smoke-scene.json'

function sceneWithCut(): Composition {
  const groups: LayerGroup[] = [
    { id: 'intro', name: 'Intro', scene: true, start: 0, end: 90, styleId: 'auto', presentation: 'grouped', x: 0, y: 0, scale: 1, opacity: 1, hidden: false },
    { id: 'step', name: 'Step', scene: true, start: 90, end: 150, styleId: 'auto', presentation: 'grouped', x: 0, y: 0, scale: 1, opacity: 1, hidden: false },
  ]
  return {
    ...createComposition(DEFAULT_OUTPUT), groups,
    layers: groups.map(group => ({ ...makeLayer('background', group.id + '-bg', group.start, group.end), groupId: group.id, color: '#f6e8dd' })),
    sceneTransitions: [{ fromGroupId: 'intro', toGroupId: 'step', style: 'fade-through-color', durationFrames: 9 }],
  }
}

describe('editable Hyperframes layers', () => {
  it('round-trips independent motion tracks and preserves siblings through a one-field save', () => {
    const scene = createComposition(DEFAULT_OUTPUT)
    const group = { ...sceneWithCut().groups[0]!, presentation: 'separate', motionShots: [
      { at: 0, center: 0, widthScale: .22, heightScale: .31, anchor: .48, portraitFloor: .56, landscapeFloor: .73 },
    ] }
    const actor = { ...makeLayer('motion', 'roller', 0, 90), groupId: group.id,
      part: { type: 'actor', style: 'animation-diagram', actor: { id: 'ball', model: 'ball',
        keys: [[0, -.7, 0, 90, 'still'], [100, .7, 0, 90, 'roll']] } } }
    const other = { ...actor, id: 'other', part: { ...actor.part, actor: {
      id: 'other', model: 'ball', keys: [[0, 1.4, 0, 90, 'still'], [100, 1.4, 0, 90, 'still']],
    } } }
    const guide = { ...makeLayer('motion', 'ruler', 0, 90), groupId: group.id,
      part: { type: 'distance', style: 'animation-diagram', sourceId: actor.id, targetId: other.id } }
    const input = parseComposition({ ...scene, groups: [group], layers: [actor, other, guide] })
    const parsed = input.layers[0]!
    const changed = parseComposition(mergeComposition(input, {
      changes: [{ id: parsed.id, fields: ['x'], value: { ...parsed, x: .2 } }],
    }))
    expect(changed.groups[0]).toEqual(group)
    expect(changed.layers[0]).toMatchObject({ kind: 'motion', x: .2, part: actor.part })
    expect(changed.layers.slice(1)).toEqual(input.layers.slice(1))
    const before = planMotion(input, 20)
    const after = planMotion(changed, 20)
    expect(after.actors.get(parsed.id)?.screen.x).toBeCloseTo(before.actors.get(parsed.id)!.screen.x + input.output.width * .2)
    expect(after.actors.get(other.id)?.screen).toEqual(before.actors.get(other.id)?.screen)
    const graphic = changed.layers[2]!
    if (graphic.kind !== 'motion') throw new Error('Missing the distance track')
    expect(after.bounds(graphic)?.width).not.toBe(before.bounds(graphic)?.width)
    const removed = parseComposition(mergeComposition(changed, { changes: [{ id: other.id, value: null }] }))
    expect(planMotion(removed, 20).bounds(graphic)).toBeUndefined()
    expect(planMotion(removed, 20).actors.get(parsed.id)?.screen).toEqual(after.actors.get(parsed.id)?.screen)
  })
  it('clears an alternate phrase when the author replaces its generated copy', () => {
    const layer = { ...makeLayer('text', 'title', 0, 90), textFit: { minSize: .04, maxReadingUnits: 3, alternate: 'Original' } }
    const scene = parseComposition({ ...createComposition(DEFAULT_OUTPUT), layers: [layer] })
    const edited = mergeComposition(scene, { changes: [{ id: layer.id, value: { ...layer, text: 'New copy' }, fields: ['text'] }] })
    expect(edited.layers[0]).toMatchObject({ text: 'New copy', textFit: null })
    expect(mergeComposition(edited, { changes: [{ id: layer.id, value: layer, fields: ['text', 'textFit'] }] }).layers[0]).toEqual(layer)
  })
  it('keeps a saved transition with its scene pair through trims', () => {
    const scene = parseComposition(sceneWithCut())
    const [cut] = findSceneCuts(scene)
    expect(cut?.frame).toBe(90)
    expect(cut?.transition?.durationFrames).toBe(9)
    expect(sampleSceneTransition([cut!], 90)).toMatchObject({ coverage: 1, color: '#f6e8dd' })
    expect(sampleSceneTransition([cut!], 100)).toBeNull()
    expect(findSceneCuts(scene, { id: 'intro-bg', start: 0, end: 89 })[0]?.frame).toBe(90)
    expect(findSceneCuts(scene, { id: 'intro', start: 0, end: 89 })).toEqual([])
    expect(findSceneCuts(scene, { id: 'step', start: 90, end: 98 })[0]?.transition?.durationFrames).toBe(4)
    const overlapping = { ...scene.groups[1]!, id: 'extra', end: 155 }
    expect(findSceneCuts({ ...scene, groups: [...scene.groups, overlapping] })).toEqual([])
    const removed = mergeComposition(scene, { changes: [], groups: scene.groups.slice(0, 1) })
    expect(removed.sceneTransitions).toEqual([])
    expect(findSceneCuts(removed)).toEqual([])
  })

  it('seeks across a scene transition in the legacy export bundle', () => {
    const bundle = compileLayerBundle(sceneWithCut(), [], {})
    const page = document.implementation.createHTMLDocument()
    page.body.innerHTML = '<main id="scene"></main>'
    let seek: (frame: number) => void = () => {}
    const gsap = { timeline: () => ({ to: (clock: { frame: number }, options: { onUpdate: () => void }) => {
      seek = frame => { clock.frame = frame; options.onUpdate() }
    } }) }
    new Function('document', 'window', 'gsap', bundle.files['scripts/scene.js']!)(page, {}, gsap)
    seek(90)
    const overlay = page.querySelector<HTMLElement>('[data-scene-transition]')!
    expect(overlay.style.opacity).toBe('1')
    seek(100)
    expect(overlay.style.display).toBe('none')
    seek(90)
    expect(overlay.style.opacity).toBe('1')
  })

  it('paints both motion treatments deterministically in the isolated bundle', () => {
    const scene = createComposition(DEFAULT_OUTPUT)
    const layer = makeLayer('action', 'roll', 0, 90)
    const calls: unknown[][] = []
    const canvas = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      return new Proxy({ canvas: this }, { get(target, method: string) {
        if (method === 'canvas') return target.canvas
        return (...args: unknown[]) => {
          if (method.endsWith('Gradient')) return { addColorStop() {} }
          if (['ellipse', 'moveTo', 'lineTo', 'translate', 'scale'].includes(method)) calls.push([method, ...args])
        }
      } }) as unknown as CanvasRenderingContext2D
    })
    try {
      const traces = ['animation-diagram', 'editorial-cutout'].map(motionStyle => {
        const input = parseComposition({ ...scene, layers: [
          { ...makeLayer('motion', 'object', 0, 90), part: { type: 'actor', style: motionStyle, actor: layer.visual.actors[0] } },
          { ...makeLayer('motion', 'backdrop', 90, 180), part: { type: 'stage', style: motionStyle, stage: 'table' } },
        ] })
        const bundle = compileLayerBundle(input, [], {})
        const page = document.implementation.createHTMLDocument()
        page.body.innerHTML = '<main id="scene"></main>'
        let seek: (frame: number) => void = () => {}
        const gsap = { timeline: () => ({ to: (clock: { frame: number }, options: { onUpdate: () => void }) => {
          seek = frame => { clock.frame = frame; options.onUpdate() }
        } }) }
        new Function('document', 'window', 'gsap', bundle.files['scripts/scene.js']!)(page, {}, gsap)
        function paint(frame: number) {
          calls.length = 0
          seek(frame)
          return calls.slice()
        }
        const first = paint(9)
        expect(first.some(([method]) => method === 'ellipse')).toBe(true)
        expect(first.flat().every(value => typeof value !== 'number' || Number.isFinite(value))).toBe(true)
        expect(paint(29)).not.toEqual(first)
        expect(paint(9)).toEqual(first)
        return first
      })
      expect(traces[0]).not.toEqual(traces[1])
    } finally {
      canvas.mockRestore()
    }
  })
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
