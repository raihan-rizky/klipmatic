import { createLayerCanvasRenderer, layerCanvasContext, type LayerCanvasSurface } from '../../../../packages/hyperframes/src/layer-canvas'
import { prepareLayerCanvasMedia } from '../../../../packages/hyperframes/src/layer-canvas-media'
import type { Composition } from '../../../../packages/hyperframes/src/layers'
import { openBrowserMp4 } from '../browserMp4'
import { BROWSER_LAYER_MAX_BYTES } from './browserExportTypes'
import { mixLayerAudio } from './layerAudio'

export interface LayerEncodeInput {
  document: Composition
  images: Record<string, string>
  signal: AbortSignal
  onProgress?: (frame: number, total: number) => void
}

export type LayerEncodeWorkerRequest = Pick<LayerEncodeInput, 'document' | 'images'>
export type LayerEncodeWorkerReply = { state: 'started' | 'unavailable' } | { state: 'failed'; error: string } |
  { state: 'progress'; frame: number; total: number } | { state: 'finished'; file: Blob }

interface EncodeSession {
  prepareFrame(frame: number): Promise<void>
  draw(frame: number): void
  addFrame(time: number, duration: number): Promise<void>
  finish(): Promise<Blob>
  cancel(): Promise<void>
  dispose(): void
}

function aborted<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    operation.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
  })
}

export function createLayerEncoder(open: (input: LayerEncodeInput) => Promise<EncodeSession>) {
  return async (input: LayerEncodeInput) => {
    const { document: { output }, signal, onProgress } = input
    const count = output.duration * output.fps
    signal.throwIfAborted()
    const session = await open(input)
    let finished = false
    try {
      for (let frame = 0; frame < count; frame++) {
        signal.throwIfAborted()
        await aborted(session.prepareFrame(frame), signal)
        signal.throwIfAborted()
        session.draw(frame)
        await aborted(session.addFrame(frame / output.fps, 1 / output.fps), signal)
        onProgress?.(frame + 1, count)
        if (frame % 4 === 3) await new Promise<void>(resolve => setTimeout(resolve, 0))
      }
      signal.throwIfAborted()
      const file = await aborted(session.finish(), signal)
      if (!file.size || file.size > BROWSER_LAYER_MAX_BYTES) throw new Error('The encoded MP4 is empty or exceeds the export size limit.')
      finished = true
      return file
    } finally {
      if (!finished) await session.cancel().catch(() => {})
      session.dispose()
    }
  }
}

export function encodeOnCanvas(canvas: LayerCanvasSurface, input: LayerEncodeInput) {
  return createLayerEncoder(async ({ document: scene, images, signal }) => {
    const audio = await mixLayerAudio(scene, signal)
    const media = await prepareLayerCanvasMedia(scene, images, signal)
    let renderer: ReturnType<typeof createLayerCanvasRenderer> | undefined
    try {
      signal.throwIfAborted()
      const drawing = renderer = createLayerCanvasRenderer(layerCanvasContext(canvas), scene, media)
      const sink = await openBrowserMp4(canvas, { ...scene.output, withAudio: audio !== null, maxBytes: BROWSER_LAYER_MAX_BYTES })
      return {
        ...sink, prepareFrame: media.prepareFrame, draw: drawing.draw,
        async finish() {
          if (audio) await sink.addAudio(audio)
          signal.throwIfAborted()
          return sink.finish()
        },
        dispose() {
          drawing.dispose()
          media.dispose()
          canvas.width = 0
          canvas.height = 0
        },
      }
    } catch (error) { renderer?.dispose(); media.dispose(); canvas.width = 0; canvas.height = 0; throw error }
  })(input)
}
