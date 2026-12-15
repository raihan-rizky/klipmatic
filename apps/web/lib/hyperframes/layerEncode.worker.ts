import { encodeOnCanvas, type LayerEncodeInput } from './layerEncodeRuntime'

const worker = globalThis as unknown as {
  onmessage: (event: MessageEvent<Omit<LayerEncodeInput, 'signal' | 'onProgress'>>) => void
  postMessage: (data: unknown) => void
}

worker.onmessage = async ({ data }) => {
  const { width, height } = data.document.output
  const canvas = new OffscreenCanvas(width, height)
  try {
    const file = await encodeOnCanvas(canvas, {
      ...data,
      signal: new AbortController().signal,
      onProgress: (frame, total) => worker.postMessage({ frame, total }),
    })
    worker.postMessage({ file })
  } catch (error) {
    worker.postMessage({ error: error instanceof Error ? error.message : 'Browser encoding failed.' })
  }
}
