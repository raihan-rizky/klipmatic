export const STAGE_SECONDS = 6
export const EXPORT_PREVIEW_TIME = 2 * STAGE_SECONDS + 1
export const STAGES = [
  { name: 'Sumber', previewTime: 1, action: 'Tempel link', detail: 'Klipmatic menyusun transkrip bertanda waktu dari audio video.' },
  { name: 'Sorotan', previewTime: STAGE_SECONDS + 3, action: 'Pilih momen', detail: 'Baca cuplikan transkrip dan pilih bagian yang ingin disimpan.' },
  { name: 'Ekspor', previewTime: EXPORT_PREVIEW_TIME, action: 'Rapikan klip', detail: 'Atur crop 9:16 dan caption di editor, lalu unduh MP4.' },
] as const

export const DURATION = STAGES.length * STAGE_SECONDS
export const ROLLER_RADIUS = 0.98
// Two frame advances turn the marked hub exactly once across each playback loop.
export const ROLLER_X = Math.PI * ROLLER_RADIUS
export const BELT_LENGTH = 4 * ROLLER_X + 2 * Math.PI * ROLLER_RADIUS
export const FRAME_PITCH = BELT_LENGTH / 6
export const SOURCE_ASPECT = 16 / 9
export const PORTRAIT_ASPECT = 9 / 16
export const PORTRAIT_FRACTION = PORTRAIT_ASPECT / SOURCE_ASPECT
export const DEFAULT_FRAMING = 0.06
export const FOOTAGE = { src: '/presets/photos/mountain-morning.webp', width: 1080, height: 1920, centerY: 0.38 } as const
export const SOURCE_BAND_HEIGHT = (FOOTAGE.width / FOOTAGE.height) / SOURCE_ASPECT
// object-position measures travel between the two edges, while the shader samples image coordinates.
export const SOURCE_IMAGE_POSITION = (FOOTAGE.centerY - SOURCE_BAND_HEIGHT / 2) / (1 - SOURCE_BAND_HEIGHT)

function ease(from: number, to: number, time: number) {
  const t = Math.max(0, Math.min(1, (time - from) / (to - from)))
  return t * t * (3 - 2 * t)
}

export function frameAt(seconds: number, framing = DEFAULT_FRAMING) {
  const t = Math.max(0, Math.min(DURATION, seconds))
  const released = 1 - ease(DURATION - 1.2, DURATION, t)
  const crop = ease(6.1, 11.1, t) * released
  const lift = ease(8.4, 12.7, t) * released
  const position = Math.max(0, Math.min(1, framing))
  const aspect = SOURCE_ASPECT + (PORTRAIT_ASPECT - SOURCE_ASPECT) * crop
  const cropWidth = aspect / SOURCE_ASPECT
  const cropLeft = (1 - cropWidth) * position
  // Advance an integer number of frames so the splice lines up at the loop boundary.
  const travel = FRAME_PITCH * (ease(0, 6, t) + ease(14, 18, t))
  return {
    stage: Math.min(STAGES.length - 1, Math.floor(t / STAGE_SECONDS)), seconds: t, crop, lift, travel,
    aspect, framing: position, cropWidth, cropLeft,
    rollerAngle: travel / ROLLER_RADIUS,
  }
}

export type TransportFrame = ReturnType<typeof frameAt>
