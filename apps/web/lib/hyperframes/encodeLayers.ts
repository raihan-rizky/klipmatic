'use client'

import { encodeOnCanvas, type LayerEncodeInput } from './layerEncodeRuntime'
export { createLayerEncoder, type LayerEncodeInput } from './layerEncodeRuntime'

function encodeInWorker(input: LayerEncodeInput): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./layerEncode.worker.ts', import.meta.url), { type: 'module' })
    const finish = () => { input.signal.removeEventListener('abort', abort); worker.terminate() }
    const abort = () => { finish(); reject(input.signal.reason) }
    worker.onmessage = ({ data }) => {
      if ('frame' in data) { input.onProgress?.(data.frame, data.total); return }
      finish()
      if (data.file instanceof Blob) resolve(data.file)
      else reject(new Error(data.error ?? 'The encoder worker returned no file.'))
    }
    worker.onerror = () => { finish(); reject(new Error('The encoder worker is unavailable.')) }
    if (input.signal.aborted) abort()
    else {
      input.signal.addEventListener('abort', abort, { once: true })
      worker.postMessage({ document: input.document, images: input.images })
    }
  })
}

export async function encodeLayerMp4(input: LayerEncodeInput): Promise<Blob> {
  input.signal.throwIfAborted()
  if (typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined' && typeof FontFace !== 'undefined') {
    try { return await encodeInWorker(input) }
    catch { input.signal.throwIfAborted() }
  }
  const canvas = document.createElement('canvas')
  canvas.width = input.document.output.width
  canvas.height = input.document.output.height
  return encodeOnCanvas(canvas, input)
}
