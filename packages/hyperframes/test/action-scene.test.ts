import { expect, test } from 'vitest'
import { parseActionScene } from '../src/action-scene/data'
import { actionProps } from '../src/action-scene/props'
import { actionState } from '../src/action-scene/state'
import { actionWorld } from '../src/action-scene/world'
import { drawAction } from '../src/action-scene/main'
import type { Drawing } from '../src/action-scene/world'

const visual = {
  stage: 'room', shot: 'wide', subject: 'subject', before: 'They are close',
  action: 'The animal backs away', payoff: 'There is room',
  actors: [{ id: 'subject', model: 'cat', keys: [[0, .4, 0, -80, 'alert'], [25, 1.6, 0, -80, 'retreat'], [100, 1.6, 0, -80, 'sit']] }],
}

test('samples a visible retreat early and deterministically', () => {
  const scene = parseActionScene(visual)
  const state = actionState()
  const actor = scene.actors[0]!
  expect(state.sample(actor, 0).x).toBe(.4)
  const mid = state.sample(actor, 15)
  expect(mid.x).toBeGreaterThan(1)
  expect(state.sample(actor, 100).x).toBe(1.6)
  expect(state.sample(actor, 15).x).toBe(mid.x)
  expect(state.sample(actor, 15).weight('retreat')).toBe(mid.weight('retreat'))
})

test('checks actor references and supported poses before saving', () => {
  expect(() => parseActionScene({ ...visual, subject: 'absent' })).toThrow()
  expect(() => parseActionScene({ ...visual, actors: [{ ...visual.actors[0], keys: [[0, 0, 0, 0, 'fly'], [100, 1, 0, 0, 'sit']] }] })).toThrow()
})

test('round-trips the editable motion treatment and validates the style', () => {
  expect(parseActionScene({ ...visual, motionStyle: 'animation-diagram' }).motionStyle).toBe('animation-diagram')
  expect(parseActionScene(visual)).not.toHaveProperty('motionStyle')
  expect(() => parseActionScene({ ...visual, motionStyle: 'unknown' })).toThrow()
})

test('the same action has different staging and movement timing independently of color', () => {
  function trace(motionStyle: string, frame: number) {
    const geometry: Array<[string, number[]]> = []
    const context = new Proxy({}, { get: (_, method: string) => (...args: number[]) => {
      if (method.endsWith('Gradient')) return { addColorStop() {} }
      if (['ellipse', 'moveTo', 'lineTo', 'translate', 'scale'].includes(method)) geometry.push([method, args])
    } }) as Drawing
    drawAction(context, parseActionScene({ ...visual, motionStyle }), 1080, 1920, frame, 0, 90, 30)
    return geometry
  }
  expect(trace('animation-diagram', 0)).not.toEqual(trace('editorial-cutout', 0))
  expect(trace('animation-diagram', 10)).not.toEqual(trace('animation-diagram', 0))
  expect(trace('editorial-cutout', 10)).not.toEqual(trace('editorial-cutout', 0))
  expect(trace('editorial-cutout', 10)).toEqual(trace('editorial-cutout', 10))
  const actor = parseActionScene(visual).actors[0]!
  const state = actionState()
  expect(state.sample(actor, 5, 3, 'animation-diagram').x).not.toBe(state.sample(actor, 5, 3, 'editorial-cutout').x)
  for (const style of ['animation-diagram', 'editorial-cutout'] as const) {
    expect(state.sample(actor, 25, 3, style).x).toBe(1.6)
  }
})

test('keeps a pouring spout above the rim when the cup is on either side', () => {
  const pose = actionState().sample({ id: 'kettle', model: 'kettle', keys: [[0, 0, 0, 90, 'pour'], [100, 0, 0, 90, 'pour']] }, 40)
  const props = actionProps(actionWorld())
  const kettle = { x: 400, y: 750, scale: 300, direction: 1 }
  for (const direction of [-1, 1]) {
    const cup = { ...kettle, x: 400 + direction * 240 }
    const pour = props.setPour(pose, kettle, cup, 'mug')
    expect(pour.direction).toBe(direction)
    expect(pour.rimY - pour.tipY).toBeGreaterThan(120)
    expect((cup.x - pour.tipX) * direction).toBeGreaterThan(0)
  }
})
