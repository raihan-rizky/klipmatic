import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from 'vitest'
import originals from '../../../packages/hyperframes/assets/original-sounds.json'

const SFX_DIR = resolve(import.meta.dirname, '../public/presets/sfx')

function readWav(path: string) {
  const bytes = readFileSync(path)
  const channels = bytes.readUInt16LE(22)
  const sampleRate = bytes.readUInt32LE(24)
  const bitsPerSample = bytes.readUInt16LE(34)
  const dataBytes = bytes.readUInt32LE(40)
  return {
    channels,
    sampleRate,
    bitsPerSample,
    samples: bytes.subarray(44, 44 + dataBytes),
    duration: dataBytes / (sampleRate * channels * (bitsPerSample / 8)),
  }
}

test.each([
  ['pop.wav', 0.18],
  ['click.wav', 0.08],
  ['bell.wav', 0.8],
  ['whoosh.wav', 0.55],
])('%s is mono 48k PCM near %ss', (name, duration) => {
  const wav = readWav(resolve(SFX_DIR, name))
  expect(wav.sampleRate).toBe(48_000)
  expect(wav.channels).toBe(1)
  expect(wav.bitsPerSample).toBe(16)
  expect(wav.duration).toBeCloseTo(duration, 2)
})

test('starter effects contain at least 50 distinct recordings at the advertised durations', () => {
  const starters = originals.filter(sound => sound.file.startsWith('starter/'))
  expect(starters.length).toBeGreaterThanOrEqual(50)
  const hashes = new Set<string>()
  for (const sound of starters) {
    const wav = readWav(resolve(SFX_DIR, sound.file))
    expect(wav).toMatchObject({ channels: 1, sampleRate: 48_000, bitsPerSample: 16 })
    expect(wav.samples.length).toBe(Math.round(sound.duration * wav.sampleRate) * 2)
    expect(wav.samples.some(sample => sample !== 0)).toBe(true)
    hashes.add(createHash('sha256').update(wav.samples).digest('hex'))
  }
  expect(hashes.size).toBe(starters.length)
})
