import type { EditSpecV3, ScenePlacement } from '@klipmatic/engine'
import type { Composition } from '../../../packages/hyperframes/src/layers'
import { createLayerCanvasRenderer } from '../../../packages/hyperframes/src/layer-canvas'
import { prepareLayerCanvasMedia } from '../../../packages/hyperframes/src/layer-canvas-media'
import { mixLayerAudio } from './hyperframes/layerAudio'
import type { ResolvedMediaAsset } from './clipTypes'
import { CLIP_LAYER_SOURCE } from './clipTimelineLayers'

export function sceneImages(clipId: string, placement: ScenePlacement): Record<string, string> {
  if (placement.sourceId === CLIP_LAYER_SOURCE) return {}
  return Object.fromEntries(
    placement.document.layers.flatMap((layer) =>
      layer.kind === 'image' && layer.assetId
        ? [[layer.assetId, `/api/clips/${clipId}/scene-sources/${placement.sourceId}/images/${layer.assetId}`]]
        : [],
    ),
  )
}

export function sceneMediaAssets(
  clipId: string,
  placements: EditSpecV3['timeline']['scenePlacements'],
): ResolvedMediaAsset[] {
  return Object.entries(placements ?? {}).map(([id, placement]) => {
    const { width, height, duration } = placement.document.output
    return {
      id,
      name: placement.sourceId === CLIP_LAYER_SOURCE
        ? placement.document.groups[0]?.name ?? placement.document.layers[0]?.name ?? 'Layer'
        : placement.document.groups.find((group) => group.scene)?.name ?? 'Generated scene',
      mediaType: 'video',
      status: 'ready',
      url: null,
      bytes: 0,
      width,
      height,
      duration,
      hasAudio: true,
      expiresAt: null,
      expiresSoon: false,
      scene: { ...placement, images: sceneImages(clipId, placement) },
    }
  })
}

export const sourceFrame = (time: number, scene: Composition) =>
  Math.min(scene.output.duration * scene.output.fps - 1, Math.max(0, Math.floor(time * scene.output.fps + 1e-7)))

export async function openScenePlacement(
  placement: NonNullable<ResolvedMediaAsset['scene']>,
  signal: AbortSignal,
  createCanvas = () => document.createElement('canvas'),
) {
  const { document: scene, images, sourceId } = placement
  const options = { transparent: sourceId === CLIP_LAYER_SOURCE }
  const canvas = createCanvas()
  canvas.width = scene.output.width
  canvas.height = scene.output.height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw Error('This device cannot draw the generated scene.')
  const media = await prepareLayerCanvasMedia(scene, images, signal)
  let drawing = createLayerCanvasRenderer(ctx, scene, media, options)
  let drawn = scene
  let mixed: ReturnType<typeof mixLayerAudio> | undefined
  let previousFrame = -1
  let closed = false
  const audio = () =>
    (mixed ??= mixLayerAudio(scene, signal).catch((error) => {
      mixed = undefined
      throw error
    }))
  return {
    canvas,
    audio,
    async frameAt(time: number, override = scene) {
      const frame = sourceFrame(time, override)
      if (previousFrame !== frame || override !== drawn) {
        await media.prepareFrame(frame, undefined, override)
        signal.throwIfAborted()
        if (closed) throw Error('Scene preview closed.')
        if (drawn !== override) {
          drawing.dispose()
          drawing = createLayerCanvasRenderer(ctx, override, media, options)
          drawn = override
        }
        drawing.draw(frame)
        previousFrame = frame
      }
      return canvas
    },
    async *readAudio(_start: number, _end: number) {
      const buffer = await audio()
      if (buffer) yield { buffer, timestamp: 0, duration: buffer.duration }
    },
    close() {
      closed = true
      drawing.dispose()
      media.dispose()
      canvas.width = 0
      mixed = undefined
    },
  }
}
