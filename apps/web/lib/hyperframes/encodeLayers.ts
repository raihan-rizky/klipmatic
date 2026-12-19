'use client'

import { hasLayerAudio } from '../../../../packages/hyperframes/src/layer-audio'
import { encodeOnCanvas, type LayerEncodeInput, type LayerEncodeWorkerReply } from './layerEncodeRuntime'

function encodeInWorker(input: LayerEncodeInput): Promise<Blob | null> {
  return new Promise((resolve, reject) => {
    let worker: Worker
    try { worker = new Worker(new URL('./layerEncode.worker.ts', import.meta.url), { type: 'module' }) }
    catch { resolve(null); return }
    let started = false
    const finish = () => { input.signal.removeEventListener('abort', abort); worker.terminate() }
    const abort = () => { finish(); reject(input.signal.reason) }
    worker.onmessage = ({ data }: MessageEvent<LayerEncodeWorkerReply>) => {
      if (data.state === 'started') { started = true; return }
      if (data.state === 'progress') { input.onProgress?.(data.frame, data.total); return }
      finish()
      if (data.state === 'finished') resolve(data.file)
      else if (data.state === 'unavailable' && !started) resolve(null)
      else reject(new Error(data.state === 'failed' ? data.error : 'The encoder worker returned no file.'))
    }
    worker.onerror = () => {
      finish()
      if (started) reject(new Error('The encoder worker stopped during rendering.'))
      else resolve(null)
    }
    if (input.signal.aborted) abort()
    else {
      input.signal.addEventListener('abort', abort, { once: true })
      try { worker.postMessage({ document: input.document, images: input.images }) }
      catch (error) { finish(); reject(error) }
    }
  })
}

export async function encodeLayerMp4(input: LayerEncodeInput): Promise<Blob> {
  input.signal.throwIfAborted()
  if (!hasLayerAudio(input.document) && typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined' && typeof FontFace !== 'undefined') {
    const file = await encodeInWorker(input)
    if (file) return file
  }
  input.signal.throwIfAborted()
  const canvas = document.createElement('canvas')
  canvas.width = input.document.output.width
  canvas.height = input.document.output.height
  return encodeOnCanvas(canvas, input)
}
