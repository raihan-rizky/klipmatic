import type { Input } from 'mediabunny'
import { expect, test, vi } from 'vitest'
import { probeLayerMp4 } from '../lib/hyperframes/browserLayerUpload'

vi.mock('mediabunny', () => ({
  EncodedPacketSink: class {
    *packets() {
      for (let frame = 0; frame < 300; frame++) yield { timestamp: frame / 30 }
    }
  },
}))

const expected = { width: 1080 as const, height: 1920 as const, fps: 30 as const, duration: 10 as const }
const video = { isVideoTrack: () => true, isAudioTrack: () => false, getCodec: async () => 'avc',
  displayWidth: 1080, displayHeight: 1920, getFirstTimestamp: async () => 0, computeDuration: async () => 10 }
const audio = { isVideoTrack: () => false, isAudioTrack: () => true, getCodec: async () => 'aac',
  getFirstTimestamp: async () => 0, computeDuration: async () => 10 }
const input = (tracks: unknown[]) => ({ getTracks: async () => tracks }) as unknown as Input

test('accepts one AAC track only for an audible snapshot', async () => {
  await expect(probeLayerMp4(input([video, audio]), expected, true)).resolves.toMatchObject({ hasAudio: true })
  await expect(probeLayerMp4(input([video]), expected)).resolves.toMatchObject({ hasAudio: false })
  await expect(probeLayerMp4(input([video]), expected, true)).rejects.toMatchObject({ code: 'EXPORT_INTEGRITY' })
  await expect(probeLayerMp4(input([video, audio]), expected)).rejects.toMatchObject({ code: 'EXPORT_INTEGRITY' })
})

test('rejects an AAC track that ends early and an unexpected audio codec', async () => {
  await expect(probeLayerMp4(input([video, { ...audio, computeDuration: async () => 2 }]), expected, true))
    .rejects.toMatchObject({ code: 'EXPORT_INTEGRITY' })
  await expect(probeLayerMp4(input([video, { ...audio, getCodec: async () => 'mp3' }]), expected, true))
    .rejects.toMatchObject({ code: 'EXPORT_INTEGRITY' })
})
