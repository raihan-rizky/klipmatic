import { canEncodeBrowserMp4 } from '../browserMp4'
import { BROWSER_LAYER_MAX_BYTES } from './browserExportTypes'
import { encodeOnCanvas, type LayerEncodeWorkerReply, type LayerEncodeWorkerRequest } from './layerEncodeRuntime'

const worker = globalThis as unknown as {
  onmessage: (event: MessageEvent<LayerEncodeWorkerRequest>) => void
  postMessage: (data: LayerEncodeWorkerReply) => void
}

worker.onmessage = async ({ data }) => {
  const { width, height } = data.document.output
  let started = false
  try {
    const canvas = new OffscreenCanvas(width, height)
    const context = canvas.getContext('2d')
    const needsFonts = data.document.layers.some(layer => layer.kind === 'text')
    const needsFilter = data.document.layers.some(layer => layer.kind === 'effect' && layer.effect === 'focus' && !layer.hidden)
    if (!context || (needsFonts && (!('fonts' in globalThis) || typeof FontFace === 'undefined')) ||
        (needsFilter && !('filter' in context)) || (Object.keys(data.images).length > 0 && typeof createImageBitmap === 'undefined') ||
        !(await canEncodeBrowserMp4({ ...data.document.output, withAudio: false, maxBytes: BROWSER_LAYER_MAX_BYTES })).supported) {
      worker.postMessage({ state: 'unavailable' })
      return
    }
    started = true
    worker.postMessage({ state: 'started' })
    const file = await encodeOnCanvas(canvas, {
      ...data,
      signal: new AbortController().signal,
      onProgress: (frame, total) => worker.postMessage({ state: 'progress', frame, total }),
    })
    worker.postMessage({ state: 'finished', file })
  } catch (error) {
    worker.postMessage(started ? { state: 'failed', error: error instanceof Error ? error.message : 'Browser encoding failed.' }
      : { state: 'unavailable' })
  }
}
