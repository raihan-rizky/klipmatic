import type { OutputSettings, RenderProbe } from '@klipmatic/hyperframes'

export function validateRenderProbe(probe: RenderProbe, output: OutputSettings): void {
  if (probe.width !== output.width || probe.height !== output.height || !Number.isFinite(probe.fps) || Math.abs(probe.fps - output.fps) > 0.001 || !Number.isFinite(probe.duration) || Math.abs(probe.duration - output.duration) > 1 / output.fps + 0.001 || probe.codec !== 'h264' || probe.pixelFormat !== 'yuv420p' || probe.hasAudio !== false) throw new Error('Encoded video does not match the revision output settings.')
}
