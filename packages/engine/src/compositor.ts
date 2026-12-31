import { captionArea, drawClipCaptions, reservedCaptionBand } from './clipStyleCaptions'
import { drawLookBackdrop, drawLookSet, drawLookTransition, lookShotBounds } from './clipVideoLooks'
import {
  clipStyleAperture, containInAperture, drawClipFilm, drawClipFrameChrome,
  drawClipStyleText, isDeviceFrame, isInsetFrame, roundFramePath, type ClipAperture, type ClipStyleFrame,
} from './clipStyleCanvas'
import { coverCrop } from './geometry'
import { sampleReframePath } from './reframe'
import type { EditSpecV3, TransitionFrameState, VisualMask, VisualTransform } from './timeline'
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
  mask?: VisualMask
  fit?: 'contain' | 'cover'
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
): { area: ClipAperture; box: ClipAperture } | null {
  const outWidth = spec.output.width
  const outHeight = spec.output.height

  context.save()
  if (style?.style.lookId) drawLookBackdrop(context, style.style.lookId, outWidth, outHeight)
  else {
    context.fillStyle = style && isInsetFrame(style.style.frameId) ? '#162128' : '#000000'
    context.fillRect(0, 0, outWidth, outHeight)
  }
  let picture: ClipAperture | undefined
  let primaryOpacity = -1
  for (const layer of [...layers].sort((left, right) => left.order - right.order)) {
    const opacity = layer.opacity * (transitionState?.opacityByClipId[layer.clipId] ?? 1)
    const destination = drawVisualLayer(context, { ...layer, opacity }, spec, layer.primary ? style : undefined)
    if (layer.primary && opacity >= primaryOpacity) {
      picture = destination
      primaryOpacity = opacity
    }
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
  const area = captionArea(spec, picture)
  const box = drawClipCaptions(context, spec, words, time, area, style)
  if (style && (style.hook.opacity > 0 || style.speaker.reveal > 0)) {
    const captionBand = spec.captions.enabled && words.length > 0 ? reservedCaptionBand(spec, area, box) : null
    drawClipStyleText(context, style, outWidth, outHeight, captionBand)
  }
  context.restore()
  return box ? { area, box } : null
}

function layerFrame(spec: CompositeSpec, layer: Pick<TimelineVisualLayer, 'primary' | 'transform' | 'fit'>,
  style?: Pick<ClipStyleFrame, 'style' | 'beat'>) {
  const { width, height } = spec.output
  const transform = layer.primary && layer.fit ? layer.transform : undefined
  const stage = { x: width * (transform?.x ?? 0), y: height * (transform?.y ?? 0),
    width: width * (transform?.width ?? 1), height: height * (transform?.height ?? 1) }
  const shot = lookShotBounds(stage.width, stage.height, style)
  const bounds = { ...shot, x: stage.x + shot.x, y: stage.y + shot.y }
  const local = clipStyleAperture(style?.style.frameId ?? 'full', bounds.width, bounds.height)
  return { stage, bounds, local, aperture: { ...local, x: bounds.x + local.x, y: bounds.y + local.y },
    radius: Math.min(bounds.width, bounds.height) * .022 }
}

export function visualLayerGeometry(spec: CompositeSpec, layer: Pick<TimelineVisualLayer, 'primary' | 'transform' | 'fit' | 'assetId' | 'sourceTime' | 'mask'>,
  width: number, height: number, style?: Pick<ClipStyleFrame,'style' | 'zoom' | 'beat'>) {
  const out = spec.output
  const frame = layerFrame(spec, layer, style)
  const { aperture, radius } = frame
  let crop = { sx: 0, sy: 0, sw: width, sh: height }
  let destination
  if (layer.mask) {
    const t = layer.transform ?? { x: .2, y: .2, width: .6, height: .6 }
    const box = layer.primary ? aperture : {
      x: t.x * out.width, y: t.y * out.height, width: t.width * out.width, height: t.height * out.height,
    }
    const side = Math.min(box.width, box.height)
    destination = layer.mask === 'circle' ? {
      x: box.x + (box.width - side) / 2, y: box.y + (box.height - side) / 2, width: side, height: side,
    } : box
    crop = coverCrop(width, height, { output: { ...out, width: destination.width, height: destination.height },
      crop: layer.primary ? spec.crop : { ...spec.crop, focusX: .5, focusY: .5, zoom: 1 } })
  } else if (style && isDeviceFrame(style.style.frameId) && style.style.deviceFit === 'contain') {
    destination = containInAperture({ x: aperture.x + radius, y: aperture.y + radius,
      width: aperture.width - radius * 2, height: aperture.height - radius * 2 }, width, height)
  } else if (layer.primary && layer.fit === 'contain') {
    destination = containInAperture(aperture, width, height)
  } else if (layer.primary) {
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
        zoom: (tracked === undefined ? spec.crop.zoom : 1) * (style?.zoom ?? 1) *
          (style?.style.lookId === 'neon-cut' && style.style.lookMotion !== false && (style.beat?.index ?? 0) % 2 ? 1.17 : 1),
      } })
    if (tracked !== undefined && width > 0 && height > 0) {
      crop.sx = Math.min(Math.max(tracked * width - crop.sw / 2, 0), Math.max(0, width - crop.sw))
    }
    destination = aperture
  } else {
    const t = layer.transform ?? { x: .2, y: .2, width: .6, height: .6 }
    destination = containInAperture({ x: t.x * out.width, y: t.y * out.height, width: t.width * out.width, height: t.height * out.height }, width, height)
  }
  return { ...frame, crop, destination }
}

function drawVisualLayer(
  context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  layer: TimelineVisualLayer,
  spec: CompositeSpec,
  style?: ClipStyleFrame,
): ClipAperture {
  const { media } = layer
  const { width, height } = dimensions(media)
  const { stage, bounds, local, aperture, radius, crop, destination } = visualLayerGeometry(spec, layer, width, height, style)
  const inset = style && isInsetFrame(style.style.frameId)
  const deviceFit = style && isDeviceFrame(style.style.frameId) && style.style.deviceFit === 'contain'

  context.save()
  context.globalAlpha = Math.min(Math.max(layer.opacity, 0), 1)
  if (layer.mask) {
    if (layer.mask === 'circle') {
      const radius = destination.width / 2
      context.beginPath()
      context.arc(destination.x + radius, destination.y + radius, radius, 0, Math.PI * 2)
    } else roundFramePath(context, destination, Math.min(destination.width, destination.height) * .12)
    context.clip()
  }
  if (style?.style.lookId) drawLookSet(context, style, stage, bounds, media, { width, height })
  if (inset) {
    context.save()
    roundFramePath(context, aperture, radius)
    context.clip()
    context.fillStyle = '#0C141B'
    context.fillRect(aperture.x, aperture.y, aperture.width, aperture.height)
  }
  if (deviceFit && !layer.mask) context.drawImage(media, destination.x, destination.y, destination.width, destination.height)
  else context.drawImage(media, crop.sx, crop.sy, crop.sw, crop.sh, destination.x, destination.y, destination.width, destination.height)
  if (style?.style.film) drawClipFilm(context, aperture, style.grainPhase)
  if (style?.style.lookId) drawLookTransition(context, style, destination)
  if (inset) context.restore()
  if (style && style.style.frameId !== 'full') {
    if (bounds.x || bounds.y) context.translate(bounds.x, bounds.y)
    drawClipFrameChrome(context, local, style, bounds.width, bounds.height, spec.output.frameRate)
  }
  context.restore()
  return destination
}
