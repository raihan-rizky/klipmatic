import { captionTokensAt } from './captions'
import { drawStyledClipCaptions } from './clipStyleCaptions'
import {
  clipStyleAperture, containInAperture, drawClipFilm, drawClipFrameChrome,
  drawClipStyleText, isDeviceFrame, isInsetFrame, roundFramePath, type ClipStyleFrame, type ClipTextBand,
} from './clipStyleCanvas'
import { coverCrop } from './geometry'
import type { TransitionFrameState, VisualTransform } from './timeline'
import type { EditSpecV1, TranscriptWord } from './types'

export interface CompositeSpec extends Pick<EditSpecV1, 'output' | 'crop'> {
  captions: EditSpecV1['captions'] & { positionX?: number }
}

export interface TimelineVisualLayer {
  clipId: string
  media: CanvasImageSource & DrawableMedia
  order: number
  transform?: VisualTransform
  fit?: 'contain'
  opacity: number
  primary: boolean
}

export interface DrawableMedia {
  readonly videoWidth?: number
  readonly videoHeight?: number
  readonly displayWidth?: number
  readonly displayHeight?: number
  readonly naturalWidth?: number
  readonly naturalHeight?: number
  readonly width?: number
  readonly height?: number
}

function dimensions(media: DrawableMedia): { width: number; height: number } {
  return {
    width: media.videoWidth ?? media.naturalWidth ?? media.displayWidth ?? media.width ?? 1,
    height: media.videoHeight ?? media.naturalHeight ?? media.displayHeight ?? media.height ?? 1,
  }
}

export function drawCompositeFrame(
  context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  media: CanvasImageSource & DrawableMedia,
  spec: CompositeSpec,
  words: TranscriptWord[],
  time: number,
): void {
  drawTimelineComposite(context, [{
    clipId: 'primary',
    media,
    order: 0,
    opacity: 1,
    primary: true,
  }], spec, words, time)
}

export function drawTimelineComposite(
  context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  layers: TimelineVisualLayer[],
  spec: CompositeSpec,
  words: TranscriptWord[],
  time: number,
  transitionState?: TransitionFrameState,
  style?: ClipStyleFrame,
): void {
  const outWidth = spec.output.width
  const outHeight = spec.output.height

  context.save()
  context.fillStyle = style && isInsetFrame(style.style.frameId) ? '#162128' : '#000000'
  context.fillRect(0, 0, outWidth, outHeight)
  for (const layer of [...layers].sort((left, right) => left.order - right.order)) {
    drawVisualLayer(context, {
      ...layer,
      opacity:
        layer.opacity * (transitionState?.opacityByClipId[layer.clipId] ?? 1),
    }, spec, layer.primary ? style : undefined)
  }
  if ((transitionState?.blackOpacity ?? 0) > 0) {
    context.save()
    context.globalAlpha = Math.min(
      Math.max(transitionState?.blackOpacity ?? 0, 0),
      1,
    )
    context.fillStyle = '#000000'
    context.fillRect(0, 0, outWidth, outHeight)
    context.restore()
  }
  if (style?.style.presetId && style.style.captionMotion) {
    drawStyledClipCaptions(context, spec, words, style.time, style)
  } else {
    drawCaptions(context, spec, words, time)
  }
  if (style && (style.hook.opacity > 0 || style.speaker.reveal > 0)) {
    const captionBand = spec.captions.enabled && words.length > 0 ? captionTextBand(context, spec) : null
    drawClipStyleText(context, style, outWidth, outHeight, captionBand)
  }
  context.restore()
}

function captionTextBand(
  context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  spec: CompositeSpec,
): ClipTextBand {
  const { fontSize, fontFamily, positionY } = spec.captions
  context.save()
  context.font = `800 ${fontSize}px ${fontFamily}`
  context.textBaseline = 'middle'
  const metrics = context.measureText('M')
  context.restore()
  const center = spec.output.height * positionY
  // Reserve the full-size caption line so the overlay anchors stay stable between words.
  return {
    top: center - Math.max(fontSize * 0.78, metrics.fontBoundingBoxAscent ?? 0),
    bottom: center + Math.max(fontSize * 0.78, metrics.fontBoundingBoxDescent ?? 0),
  }
}

function drawVisualLayer(
  context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  layer: TimelineVisualLayer,
  spec: CompositeSpec,
  style?: ClipStyleFrame,
): void {
  const { media } = layer
  const { width, height } = dimensions(media)
  const outWidth = spec.output.width
  const outHeight = spec.output.height
  const aperture = clipStyleAperture(style?.style.frameId ?? 'full', outWidth, outHeight)
  const inset = style && isInsetFrame(style.style.frameId)
  const deviceFit = style && isDeviceFrame(style.style.frameId) && style.style.deviceFit === 'contain'
  const frameRadius = Math.min(outWidth, outHeight) * 0.022

  context.save()
  context.globalAlpha = Math.min(Math.max(layer.opacity, 0), 1)
  if (inset) {
    context.save()
    roundFramePath(context, aperture, frameRadius)
    context.clip()
    context.fillStyle = '#0C141B'
    context.fillRect(aperture.x, aperture.y, aperture.width, aperture.height)
  }
  if (deviceFit) {
    const fitted = containInAperture({
      x: aperture.x + frameRadius,
      y: aperture.y + frameRadius,
      width: aperture.width - frameRadius * 2,
      height: aperture.height - frameRadius * 2,
    }, width, height)
    context.drawImage(media, fitted.x, fitted.y, fitted.width, fitted.height)
  } else if (layer.primary && (layer.fit !== 'contain' || inset)) {
    const crop = coverCrop(width, height, {
      output: { ...spec.output, width: aperture.width, height: aperture.height },
      crop: { ...spec.crop, zoom: spec.crop.zoom * (style?.zoom ?? 1) },
    })
    context.drawImage(
      media,
      crop.sx,
      crop.sy,
      crop.sw,
      crop.sh,
      aperture.x,
      aperture.y,
      aperture.width,
      aperture.height,
    )
  } else {
    const transform = layer.transform ?? { x: 0.2, y: 0.2, width: 0.6, height: 0.6 }
    const boxX = transform.x * outWidth
    const boxY = transform.y * outHeight
    const boxWidth = transform.width * outWidth
    const boxHeight = transform.height * outHeight
    const scale = Math.min(boxWidth / width, boxHeight / height)
    const destinationWidth = width * scale
    const destinationHeight = height * scale
    context.drawImage(
      media,
      0,
      0,
      width,
      height,
      boxX + (boxWidth - destinationWidth) / 2,
      boxY + (boxHeight - destinationHeight) / 2,
      destinationWidth,
      destinationHeight,
    )
  }
  if (style?.style.film) drawClipFilm(context, aperture, style.grainPhase)
  if (inset) context.restore()
  if (style) drawClipFrameChrome(context, aperture, style, outWidth, outHeight, spec.output.frameRate)
  context.restore()
}

function drawCaptions(
  context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  spec: CompositeSpec,
  words: TranscriptWord[],
  time: number,
): void {
  const outWidth = spec.output.width
  const outHeight = spec.output.height
  if (spec.captions.enabled) {
    const tokens = captionTokensAt(words, time, spec.captions.maxWordsPerLine)
    if (tokens.length > 0) {
      context.font = `800 ${spec.captions.fontSize}px ${spec.captions.fontFamily}`
      context.textBaseline = 'middle'
      context.textAlign = 'left'
      const gap = spec.captions.fontSize * 0.24
      const widths = tokens.map((token) => context.measureText(token.text).width)
      const total = widths.reduce((sum, value) => sum + value, 0) + gap * (tokens.length - 1)
      const paddingX = spec.captions.fontSize * 0.35
      const paddingY = spec.captions.fontSize * 0.28
      const y = outHeight * spec.captions.positionY
      let x = Math.min(
        Math.max(outWidth * (spec.captions.positionX ?? 0.5) - total / 2, paddingX),
        outWidth - total - paddingX,
      )

      context.fillStyle = spec.captions.backgroundColor
      context.fillRect(
        x - paddingX,
        y - spec.captions.fontSize / 2 - paddingY,
        total + paddingX * 2,
        spec.captions.fontSize + paddingY * 2,
      )
      for (let index = 0; index < tokens.length; index += 1) {
        const token = tokens[index]!
        context.fillStyle = token.active
          ? spec.captions.activeColor
          : spec.captions.textColor
        context.fillText(token.text, x, y)
        x += widths[index]! + gap
      }
    }
  }
}
