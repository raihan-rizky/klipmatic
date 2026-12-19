import type { Composition } from '../../../../packages/hyperframes/src/layers'
import { getLayerSoundSegments, mixSoundSamples, SOUND_SAMPLE_RATE, type LayerSoundSegment } from '../../../../packages/hyperframes/src/layer-audio'
import { getSoundEffect } from '../../../../packages/hyperframes/src/sound-catalog'

export async function loadLayerAudio(segments: LayerSoundSegment[], duration: number, signal: AbortSignal): Promise<AudioBuffer | null> {
  signal.throwIfAborted()
  if (segments.length === 0) return null
  const decoder = new OfflineAudioContext(1, 1, SOUND_SAMPLE_RATE)
  const sources = await Promise.all([...new Set(segments.map(segment => segment.soundId))].map(async (id) => {
    const sound = getSoundEffect(id)
    if (!sound) throw new Error('A sound is missing from the bundled library.')
    try {
      const response = await fetch(sound.url, { signal })
      if (!response.ok) throw new Error('Sound file unavailable.')
      const decoded = await decoder.decodeAudioData(await response.arrayBuffer())
      signal.throwIfAborted()
      return [id, decoded.getChannelData(0)] as const
    } catch (error) {
      signal.throwIfAborted()
      throw new Error(`Could not load the sound effect ${sound.name}.`, { cause: error })
    }
  }))
  const length = Math.round(duration * SOUND_SAMPLE_RATE)
  const samples = mixSoundSamples(length, segments, new Map(sources))
  const buffer = new AudioBuffer({ length, sampleRate: SOUND_SAMPLE_RATE, numberOfChannels: 2 })
  buffer.copyToChannel(samples, 0)
  buffer.copyToChannel(samples, 1)
  return buffer
}

export function mixLayerAudio(scene: Composition, signal: AbortSignal) {
  return loadLayerAudio(getLayerSoundSegments(scene), scene.output.duration, signal)
}
