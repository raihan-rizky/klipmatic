import { describe, expect, test } from 'vitest'
import { DEFAULT_OUTPUT } from '../src/contracts'
import { canvasLayerGeometry } from '../src/layer-canvas-geometry'
import { changedLayerFields, createComposition, makeLayer, mergeComposition, parseComposition } from '../src/layers'

function fixture() {
  const source = {
    ...makeLayer('shape', 'slider', 0, 90), x: .2, y: .2, width: .15, height: .11,
    keyframes: [[0, 0, 0, 1, 0, 1, 1], [100, .3, .12, 1, 0, 1, 1]], easing: 'linear',
    drawing: [{ commands: [['M', .1, .2], ['Q', .5, 0, .9, .2], ['L', .9, .8], ['Z']], stroke: .04 }],
  }
  const destination = { ...makeLayer('shape', 'track', 0, 90), x: .67, y: .45, width: .2, height: .13 }
  const guide = { ...makeLayer('shape', 'guide', 0, 90), x: 0, y: 0, width: 1, height: 1, link: { from: 'slider', to: 'track', style: 'measure' } }
  return { ...createComposition(DEFAULT_OUTPUT), layers: [source, destination, guide] }
}

describe('independent brief art tracks', () => {
  test('a save after reload marks only the intentionally changed field', () => {
    const scene = parseComposition(fixture())
    const restored = parseComposition(JSON.parse(JSON.stringify(scene)))
    for (const [index, layer] of restored.layers.entries()) {
      expect(changedLayerFields(scene.layers[index]!, { ...layer, x: layer.x + .02 })).toEqual(['x'])
    }
  })

  test('round-trips the drawing and choreography through a change to one layer', () => {
    const input = fixture()
    const scene = parseComposition(input)
    expect(scene.layers[0]).toMatchObject({ drawing: input.layers[0]!.drawing, keyframes: input.layers[0]!.keyframes })
    const moved = mergeComposition(scene, { changes: [{ id: 'slider', fields: ['x'], value: { ...scene.layers[0]!, x: .28 } }] })
    expect(moved.layers[0]).toMatchObject({ x: .28, drawing: input.layers[0]!.drawing })
    expect(moved.layers.slice(1)).toEqual(scene.layers.slice(1))
  })

  test('measures an animated object and its connected guide at the same frame', () => {
    const scene = parseComposition(fixture())
    function at(frame: number, x?: number) {
      return Object.fromEntries(canvasLayerGeometry(scene, frame, { hasImage: () => false,
        ...(x === undefined ? {} : { position: { id: 'slider', x, y: .2 } }) }).map(hit => [hit.id, hit.bounds]))
    }
    const width = scene.output.width
    expect(at(89).slider!.x - at(0).slider!.x).toBeCloseTo(.3 * width)
    expect(at(89).guide!.x).toBeGreaterThan(at(0).guide!.x)
    expect(at(0, .26).guide!.x).toBeGreaterThan(at(0).guide!.x)
    expect(at(89).track).toEqual(at(0).track)
    scene.layers[0]!.hidden = true
    expect(at(0).guide).toBeUndefined()
  })

  test('rejects path commands outside the finite drawing vocabulary', () => {
    const input = fixture()
    input.layers[0]!.drawing![0]!.commands[1]![0] = 'text'
    expect(() => parseComposition(input)).toThrow(/vector/)
  })
})
