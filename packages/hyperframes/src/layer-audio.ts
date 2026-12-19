import type { Composition } from './layers'
import { getSoundEffect } from './sound-catalog'

export const SOUND_SAMPLE_RATE = 48_000

export interface LayerSoundSegment {
  soundId: string
  outputSample: number
  sourceSample: number
  sampleCount: number
  volume: number
}

export function getLayerSoundSegments(scene: Composition): LayerSoundSegment[] {
  const groups = new Map(scene.groups.map(group => [group.id, group]))
  const { duration, fps } = scene.output
  const sampleAt = (frame: number) => Math.round(frame * SOUND_SAMPLE_RATE / fps)
  const segments: LayerSoundSegment[] = []
  for (const layer of scene.layers) {
    if (layer.kind !== 'sound' || layer.hidden || layer.volume === 0) continue
    const group = layer.groupId ? groups.get(layer.groupId) : undefined
    const sound = getSoundEffect(layer.soundId)
    if (group?.hidden || !sound) continue
    const start = Math.max(0, layer.start, group?.start ?? 0)
    const end = Math.min(duration * fps, layer.end, group?.end ?? duration * fps)
    const outputSample = sampleAt(start)
    const sourceSample = sampleAt(layer.sourceOffset + start - layer.start)
    const sampleCount = Math.min(sampleAt(end) - outputSample, Math.round(sound.duration * SOUND_SAMPLE_RATE) - sourceSample)
    if (sampleCount > 0) segments.push({ soundId: sound.id, outputSample, sourceSample, sampleCount, volume: layer.volume })
  }
  return segments
}

export function hasLayerAudio(scene: Composition): boolean {
  return getLayerSoundSegments(scene).length > 0
}

export function mixSoundSamples(length: number, segments: LayerSoundSegment[], sources: ReadonlyMap<string, Float32Array>) {
  const output = new Float32Array(length)
  for (const { soundId, outputSample, sourceSample, sampleCount, volume } of segments) {
    const source = sources.get(soundId)
    if (!source || source.length < sourceSample + sampleCount) throw new Error('A bundled sound is incomplete.')
    for (let index = 0; index < sampleCount; index++) {
      const target = outputSample + index
      output[target] = output[target]! + source[sourceSample + index]! * volume
    }
  }
  let peak = 1
  for (const sample of output) peak = Math.max(peak, Math.abs(sample))
  if (peak > 1) {
    for (let index = 0; index < length; index++) output[index] = output[index]! / peak
  }
  return output
}
