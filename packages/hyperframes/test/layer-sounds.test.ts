import { describe, expect, test } from 'vitest'
import { DEFAULT_OUTPUT } from '../src/contracts'
import { createComposition, makeLayer, makeSoundLayer, parseComposition, parseLayer } from '../src/layers'
import { getSoundEffect, SOUND_CATALOG } from '../src/sound-catalog'
import { getLayerSoundSegments, hasLayerAudio, mixSoundSamples } from '../src/layer-audio'

describe('bundled sound layers', () => {
  const clickId = 'builtin:sfx:click'
  const popId = 'builtin:sfx:pop'

  test('keeps every catalog ID unique and preserves the original asset URLs', () => {
    expect(SOUND_CATALOG).toHaveLength(197)
    expect(new Set(SOUND_CATALOG.map(sound => sound.id)).size).toBe(SOUND_CATALOG.length)
    expect(getSoundEffect(clickId)).toMatchObject({ name: 'Click', url: '/presets/sfx/click.wav', duration: .08 })
    expect(getSoundEffect('https://example.com/sound.wav')).toBeUndefined()
  })

  test('keeps a sub-frame sound available and rejects an unknown source', () => {
    const short = SOUND_CATALOG.find(sound => sound.duration < 1 / 30)!
    const cue = makeSoundLayer('sound-1', short.id, 299, 300, 30)
    expect(parseLayer(cue, 300)).toMatchObject({ kind: 'sound', soundId: short.id, start: 299, end: 300, sourceOffset: 0 })
    expect(() => parseLayer({ ...cue, soundId: 'builtin:sfx:unknown' }, 300)).toThrow()
  })

  test('gives sound cues their own capacity alongside 48 visual layers', () => {
    const scene = createComposition(DEFAULT_OUTPUT)
    const visuals = Array.from({ length: 48 }, (_, index) => makeLayer('shape', `shape-${index}`, 0, 30))
    const sounds = Array.from({ length: 12 }, (_, index) => makeSoundLayer(`sound-${index}`, popId, index, 300, 30))
    expect(parseComposition({ ...scene, layers: [...visuals, ...sounds] }).layers).toHaveLength(60)
    expect(() => parseComposition({ ...scene, layers: [...sounds, makeSoundLayer('extra-sound', clickId, 0, 300, 30)] })).toThrow()
    expect(() => parseComposition({ ...scene, layers: [...visuals, makeLayer('shape', 'extra-shape', 0, 30)] })).toThrow()
  })

  test('mixes at exact sample offsets and keeps a sub-frame cue short', () => {
    const short = SOUND_CATALOG.find(sound => sound.duration < 1 / 30)!
    const scene = createComposition(DEFAULT_OUTPUT)
    scene.layers = [makeSoundLayer('click', short.id, 5, 300, 30)]
    const count = Math.round(short.duration * 48_000)
    const segments = getLayerSoundSegments(scene)
    expect(segments).toEqual([{ soundId: short.id, outputSample: 8_000, sourceSample: 0, sampleCount: count, volume: .65 }])
    const inputs = new Map([[short.id, new Float32Array(count).fill(1)]])
    const mixed = mixSoundSamples(9_600, [...segments, ...segments], inputs)
    expect(mixed[7_999]).toBe(0)
    expect(mixed[8_000]).toBe(1)
    expect(mixed[8_000 + count]).toBe(0)
  })

  test('clamps to the scene group, uses the source offset, and respects mute', () => {
    const scene = createComposition(DEFAULT_OUTPUT)
    scene.groups = [{ id: 'group', name: 'Group', styleId: 'test', presentation: 'grouped', start: 11, end: 20,
      x: 0, y: 0, scale: 1, opacity: 1, hidden: false }]
    const cue = { ...makeSoundLayer('sound', clickId, 10, 300, 30), groupId: 'group', sourceOffset: 1 }
    scene.layers = [cue]
    expect(getLayerSoundSegments(scene)[0]).toMatchObject({ outputSample: 17_600, sourceSample: 3_200, sampleCount: 640 })
    expect(hasLayerAudio({ ...scene, groups: [{ ...scene.groups[0]!, hidden: true }] })).toBe(false)
    expect(hasLayerAudio({ ...scene, layers: [{ ...cue, volume: 0 }] })).toBe(false)
    expect(hasLayerAudio({ ...scene, layers: [{ ...cue, sourceOffset: 3 }] })).toBe(false)
  })
})
