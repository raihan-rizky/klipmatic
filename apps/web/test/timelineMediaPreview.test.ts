import { expect, test } from 'vitest'
import { collectAudioPeaks } from '@/lib/timelineMediaPreview'

test('waveform keeps silence, off-center impulses and the loudest channel within the trimmed interval', () => {
  const peaks = new Float32Array(4)
  const samples = new Float32Array(20)
  samples[1] = 1
  samples[7] = -.25
  samples[14] = .8
  collectAudioPeaks(peaks, samples, 8, 0, .5, 2.5)
  collectAudioPeaks(peaks, new Float32Array([.5, 0, 0, 0]), 8, .5, .5, 2.5)
  expect([...peaks]).toEqual([.5, 0, expect.closeTo(.8), 0])
})
