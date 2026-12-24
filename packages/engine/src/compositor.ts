import { captionTokensAt } from './captions'
import { drawStyledClipCaptions } from './clipStyleCaptions'
import {
  clipStyleAperture, containInAperture, drawClipFilm, drawClipFrameChrome,
  drawClipStyleText, isDeviceFrame, isInsetFrame, roundFramePath, type ClipStyleFrame, type ClipTextBand,
} from './clipStyleCanvas'
import { coverCrop } from './geometry'
import { sampleReframePath } from './reframe'
import type { EditSpecV3, TransitionFrameState, VisualTransform } from './timeline'
import type { EditSpecV1, TranscriptWord } from './types'

export interface CompositeSpec extends Pick<EditSpecV3, 'output' | 'crop' | 'reframe'> {
  captions: EditSpecV1['captions'] & { positionX?: number }
}

export interface TimelineVisualLayer {
  clipId: string
  assetId?: string
  sourceTime?: number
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

export function visualLayerGeometry(spec: CompositeSpec, layer: Pick<TimelineVisualLayer, 'primary' | 'transform' | 'fit' | 'assetId' | 'sourceTime'>,
  width: number, height: number, style?: Pick<ClipStyleFrame,'style' | 'zoom'>) {
  const out = spec.output
  const aperture = clipStyleAperture(style?.style.frameId ?? 'full', out.width, out.height)
  const radius = Math.min(out.width, out.height) * .022
  let crop = { sx: 0, sy: 0, sw: width, sh: height }
  let destination
  if (style && isDeviceFrame(style.style.frameId) && style.style.deviceFit === 'contain') {
    destination = containInAperture({ x: aperture.x + radius, y: aperture.y + radius,
      width: aperture.width - radius * 2, height: aperture.height - radius * 2 }, width, height)
  } else if (layer.primary && (layer.fit !== 'contain' || (style && isInsetFrame(style.style.frameId)))) {
    const { reframe } = spec
    const { sourceTime } = layer
    const tracked = reframe && reframe.assetId === layer.assetId &&
      sourceTime !== undefined && Number.isFinite(sourceTime)
      ? sampleReframePath(reframe.path, sourceTime)
      : undefined
    crop = coverCrop(width, height, { output: { ...out, width: aperture.width, height: aperture.height },
      crop: {
        ...spec.crop,
        focusY: tracked === undefined ? spec.crop.focusY : 0.5,
        zoom: (tracked === undefined ? spec.crop.zoom : 1) * (style?.zoom ?? 1),
      } })
    if (tracked !== undefined && width > 0 && height > 0) {
      crop.sx = Math.min(Math.max(tracked * width - crop.sw / 2, 0), Math.max(0, width - crop.sw))
    }
    destination = aperture
  } else {
    const t = layer.transform ?? { x: .2, y: .2, width: .6, height: .6 }
    destination = containInAperture({ x: t.x * out.width, y: t.y * out.height, width: t.width * out.width, height: t.height * out.height }, width, height)
  }
  return { crop, destination }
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
  const { crop, destination } = visualLayerGeometry(spec, layer, width, height, style)
  if (deviceFit) context.drawImage(media, destination.x, destination.y, destination.width, destination.height)
  else context.drawImage(media, crop.sx, crop.sy, crop.sw, crop.sh, destination.x, destination.y, destination.width, destination.height)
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
