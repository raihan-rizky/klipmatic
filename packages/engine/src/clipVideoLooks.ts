import type { ClipVideoLookId } from './clipStyle'
import type { ClipAperture, ClipCanvas, ClipStyleFrame } from './clipStyleCanvas'
import type { DrawableMedia } from './compositor'
import { coverCrop } from './geometry'

type LookFrame = Pick<ClipStyleFrame, 'style' | 'beat'>
type Footage = CanvasImageSource & DrawableMedia
const backdropColors = { 'studio-stack': '#E9E2F3', 'neon-cut': '#171125', 'film-strip': '#302923' }

export function lookShotBounds(width: number, height: number, frame?: LookFrame): ClipAperture {
  const portrait = height > width
  const beat = frame?.style.lookMotion === false ? undefined : frame?.beat
  const settle = beat ? Math.pow(1 - Math.min(1, beat.elapsed / .38), 3) : 0
  switch (frame?.style.lookId) {
    case 'studio-stack':
      return portrait
        ? { x: width * (.21 + settle * .055), y: height * .12, width: width * .73, height: height * .70 }
        : { x: width * (.35 + settle * .045), y: height * .10, width: width * .60, height: height * .78 }
    case 'neon-cut': {
      const tight = beat && beat.index % 2 === 1 ? .025 : 0
      return { x: width * (.065 - tight), y: height * (.085 - tight),
        width: width * (.87 + tight * 2), height: height * (.73 + tight * 2) }
    }
    case 'film-strip':
      return portrait
        ? { x: width * .087, y: height * .095, width: width * .826, height: height * .57 }
        : { x: width * .065, y: height * .105, width: width * .60, height: height * .79 }
    default:
      return { x: 0, y: 0, width, height }
  }
}

export function drawLookBackdrop(context: ClipCanvas, look: ClipVideoLookId, width: number, height: number) {
  context.fillStyle = backdropColors[look]
  context.fillRect(0, 0, width, height)
  if (look !== 'neon-cut') return
  const grid = Math.min(width, height) * .075
  context.strokeStyle = '#352943'
  context.lineWidth = grid * .026
  context.beginPath()
  for (let x = grid / 2; x < width; x += grid) {
    context.moveTo(x, 0)
    context.lineTo(x, height)
  }
  for (let y = grid / 2; y < height; y += grid) {
    context.moveTo(0, y)
    context.lineTo(width, y)
  }
  context.stroke()
}

// Each secondary panel samples the current source frame, including after trims and seeks.
function drawPanel(context: ClipCanvas, media: Footage, source: { width: number; height: number },
  box: ClipAperture, focus: number, zoom: number, tint: string) {
  if (source.width <= 0 || source.height <= 0 || box.width <= 0 || box.height <= 0) return
  const { sx, sy, sw, sh } = coverCrop(source.width, source.height, {
    output: box, crop: { mode: 'cover', focusX: focus, focusY: .5, zoom },
  })
  context.drawImage(media, sx, sy, sw, sh, box.x, box.y, box.width, box.height)
  context.fillStyle = tint
  context.fillRect(box.x, box.y, box.width, box.height)
}

export function drawLookSet(context: ClipCanvas, frame: ClipStyleFrame, stage: ClipAperture, shot: ClipAperture,
  media: Footage, source: { width: number; height: number }) {
  const { width: w, height: h } = stage
  const unit = Math.min(w, h)
  const portrait = h > w
  const x = shot.x - stage.x
  const y = shot.y - stage.y
  const beat = frame.style.lookMotion === false ? undefined : frame.beat
  context.save()
  context.translate(stage.x, stage.y)
  context.beginPath()
  context.rect(0, 0, w, h)
  context.clip()

  if (frame.style.lookId === 'studio-stack') {
    const back = { x: w * .055, y: h * .29, width: w * .62, height: h * .45 }
    const border = unit * .009
    context.fillStyle = '#FAF7FD'
    context.fillRect(back.x - border, back.y - border, back.width + border * 2, back.height + border * 2)
    drawPanel(context, media, source, back, .25, 1, '#7A52974D')
    context.fillStyle = '#9668CE'
    context.fillRect(x + unit * .016, y + unit * .02, shot.width, shot.height)
    context.fillStyle = '#FEFCFF'
    context.fillRect(x - border, y - border, shot.width + 2 * border, shot.height + 2 * border)
    context.fillStyle = '#6E39A1'
    context.fillRect(x - border, y - unit * .032, shot.width * (.19 + (beat?.phase ?? .55) * .18), unit * .02)
  } else if (frame.style.lookId === 'neon-cut') {
    const edge = unit * .009
    context.fillStyle = '#FD79BF'
    context.fillRect(x - edge, y - edge, shot.width * .38, edge)
    context.fillRect(x - edge, y - edge, edge, shot.height * .21)
    context.fillStyle = '#78EFE2'
    context.fillRect(x + shot.width * .62, y + shot.height, shot.width * .38 + edge, edge)
    context.fillRect(x + shot.width, y + shot.height * .79, edge, shot.height * .21)
    const step = w * .87 / 12
    const active = (beat?.index ?? 0) % 12
    for (let i = 0; i < 12; i++) {
      const height = unit * (i === active ? .046 : .017)
      context.fillStyle = i === active ? '#FD79BF' : '#716184'
      context.fillRect(w * .065 + i * step, h * .91 - height, step * .76, height)
    }
  } else if (frame.style.lookId === 'film-strip') {
    const border = unit * .008
    context.fillStyle = '#DDC8A5'
    context.fillRect(x - border, y - border, shot.width + border * 2, shot.height + border * 2)
    for (let i = 0; i < 2; i++) {
      const box = portrait
        ? { x: w * (.087 + i * .429), y: h * .704, width: w * .397, height: h * .185 }
        : { x: w * .697, y: h * (.105 + i * .414), width: w * .238, height: h * .376 }
      const reverse = (beat?.index ?? 0) % 2
      drawPanel(context, media, source, box, (i + reverse) % 2 === 0 ? .16 : .84, i === 0 ? 1.22 : 1.68, '#9F64262B')
    }
    const spacing = unit * .105
    const count = Math.ceil((portrait ? h : w) / spacing) + 1
    const drift = (beat?.phase ?? 0) * spacing
    context.fillStyle = '#CFB895'
    for (let i = 0; i < count; i++) {
      const offset = i * spacing - drift
      if (portrait) {
        context.fillRect(w * .025, offset, w * .026, spacing * .47)
        context.fillRect(w * .949, offset, w * .026, spacing * .47)
      } else {
        context.fillRect(offset, h * .030, spacing * .47, h * .033)
        context.fillRect(offset, h * .937, spacing * .47, h * .033)
      }
    }
  }
  context.restore()
}

export function drawLookTransition(context: ClipCanvas, frame: ClipStyleFrame, picture: ClipAperture) {
  const beat = frame.beat
  if (!beat || frame.style.lookMotion === false || beat.index === 0) return
  const t = Math.max(beat.elapsed / .28, beat.phase * 2)
  if (t >= 1) return
  const { x, y, width, height } = picture
  if (frame.style.lookId === 'neon-cut') {
    const left = Math.max(0, t - .09)
    context.fillStyle = '#FC71B9B3'
    context.fillRect(x + left * width, y, (t - left) * width, height)
  } else if (frame.style.lookId === 'film-strip') {
    const shutter = height * .5 * (1 - t) ** 2
    context.fillStyle = '#201B18'
    context.fillRect(x, y, width, shutter)
    context.fillRect(x, y + height - shutter, width, shutter)
  }
}
