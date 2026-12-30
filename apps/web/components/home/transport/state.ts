export const STAGE_SECONDS = 6
export const EXPORT_PREVIEW_TIME = 2 * STAGE_SECONDS + 1
export const STAGES = [
  { name: 'Sumber', previewTime: 1, action: 'Tempel link', detail: 'Klipmatic menyusun transkrip bertanda waktu dari audio video.' },
  { name: 'Sorotan', previewTime: STAGE_SECONDS + 3, action: 'Pilih momen', detail: 'Baca cuplikan transkrip dan pilih bagian yang ingin disimpan.' },
  { name: 'Ekspor', previewTime: EXPORT_PREVIEW_TIME, action: 'Rapikan klip', detail: 'Atur crop 9:16 dan caption di editor, lalu unduh MP4.' },
] as const

export const DURATION = STAGES.length * STAGE_SECONDS
export const ROLLER_RADIUS = .98
export const ROLLER_X = Math.PI * ROLLER_RADIUS
export const BELT_LENGTH = 4 * ROLLER_X + 2 * Math.PI * ROLLER_RADIUS
export const FRAME_PITCH = BELT_LENGTH / 6

export const SOURCE_ASPECT = 16 / 9
export const PORTRAIT_FRACTION = (9 / 16) / SOURCE_ASPECT
export const FILM_HEIGHT = 2.06
export const PICTURE_HEIGHT = 1.60
export const PICTURE_WIDTH = PICTURE_HEIGHT * SOURCE_ASPECT

export const DEFAULT_FRAMING = .06
export const FOOTAGE = { src: '/presets/photos/mountain-morning.webp', width: 1080, height: 1920, centerY: .38 } as const
export const SOURCE_BAND_HEIGHT = (FOOTAGE.width / FOOTAGE.height) / SOURCE_ASPECT
// CSS object-position measures travel between edges. The shader samples the image itself.
export const SOURCE_IMAGE_POSITION = (FOOTAGE.centerY - SOURCE_BAND_HEIGHT / 2) / (1 - SOURCE_BAND_HEIGHT)

type Point = [number, number, number]

function ease(from: number, to: number, time: number) {
  const t = Math.max(0, Math.min(1, (time - from) / (to - from)))
  return t * t * (3 - 2 * t)
}

export function frameAt(seconds: number, framing = DEFAULT_FRAMING) {
  const t = Math.max(0, Math.min(DURATION, seconds))
  const advance = ease(0, STAGE_SECONDS, t)
  // Two frame advances turn the marked hub exactly once per loop.
  const travel = FRAME_PITCH * (advance + ease(16.6, DURATION, t))
  const crop = ease(6.05, 10.5, t) * (1 - ease(15.05, 16.55, t))
  const lift = ease(10.1, 12.75, t) * (1 - ease(14.95, 16.45, t))
  const gate = ease(0, .6, t) * (1 - ease(15.6, 16.6, t))
  const scan = ease(6.35, 9.85, t)
  const exposure = ease(6.35, 6.85, t) * (1 - ease(9.45, 9.85, t))
  const position = Math.max(0, Math.min(1, framing))
  const cropWidth = 1 - (1 - PORTRAIT_FRACTION) * crop
  const cropLeft = (1 - cropWidth) * position
  const filmX = (advance + .5) * FRAME_PITCH - ROLLER_X
  const offset = (cropLeft + cropWidth / 2 - .5) * PICTURE_WIDTH
  const height = PICTURE_HEIGHT + 1.05 * lift
  const outputX = .78 + .56 * (position - .5)
  const origin: Point = [
    (filmX + offset) * (1 - lift) + outputX * lift,
    .62 * lift,
    ROLLER_RADIUS + .045 + 1.02 * lift,
  ]
  return {
    seconds: t, travel, rollerAngle: travel / ROLLER_RADIUS, lift, gate, scan, exposure,
    cropWidth, cropLeft, framing: position,
    clip: { origin, height, width: height * SOURCE_ASPECT * cropWidth, yaw: -.12 * lift, pitch: -.29 * lift },
  }
}

export type TransportFrame = ReturnType<typeof frameAt>
