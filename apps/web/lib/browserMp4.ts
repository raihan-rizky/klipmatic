import type { LayerCanvasSurface } from '../../../packages/hyperframes/src/layer-canvas'

export interface Mp4Config {
  width: number
  height: number
  fps: number
  withAudio: boolean
  maxBytes?: number
}

interface BrowserMp4Sink<File extends ArrayBuffer | Blob> {
  addFrame(timestamp: number, duration: number): Promise<void>
  addAudio(buffer: AudioBuffer): Promise<void>
  finish(): Promise<File>
  cancel(): Promise<void>
}

export async function canEncodeBrowserMp4(config: Mp4Config): Promise<{ supported: boolean; reason: string | null }> {
  const { canEncodeAudio, canEncodeVideo, QUALITY_HIGH } = await import('mediabunny')
  if (!globalThis.isSecureContext || !('VideoEncoder' in globalThis) || !await canEncodeVideo('avc', {
    width: config.width, height: config.height, bitrate: QUALITY_HIGH,
  })) return { supported: false, reason: `This device cannot encode ${config.width} × ${config.height} MP4 at ${config.fps} fps.` }
  const codec = config.maxBytes ? await layerCodec(config) : undefined
  if (config.maxBytes && !codec) return { supported: false, reason: `This device cannot encode ${config.width} × ${config.height} MP4 at ${config.fps} fps.` }
  if (config.withAudio && !await canEncodeAudio('aac', { sampleRate: 48_000, numberOfChannels: 2, bitrate: 160_000 })) {
    return { supported: false, reason: 'This browser cannot encode AAC audio for MP4.' }
  }
  return { supported: true, reason: null }
}

async function layerCodec(config: Mp4Config) {
  for (const codec of ['avc1.640029', 'avc1.4d0029', 'avc1.420029']) {
    try {
      if ((await VideoEncoder.isConfigSupported({ codec, width: config.width, height: config.height,
        framerate: config.fps, bitrate: 5_000_000, avc: { format: 'avc' } })).supported) return codec
    } catch { continue }
  }
}

function boundedStorage(limit: number) {
  const pageSize = 1024 * 1024
  const pages: Uint8Array<ArrayBuffer>[] = []
  let length = 0
  return {
    write({ data, position }: { data: Uint8Array; position: number }) {
      if (position + data.length > limit) throw new Error('The MP4 exceeds the export size limit.')
      for (let written = 0; written < data.length;) {
        const offset = position + written
        const page = Math.floor(offset / pageSize)
        const start = offset % pageSize
        const count = Math.min(pageSize - start, data.length - written)
        pages[page] ??= new Uint8Array(pageSize)
        pages[page]!.set(data.subarray(written, written + count), start)
        written += count
      }
      length = Math.max(length, position + data.length)
    },
    file() {
      return new Blob(Array.from({ length: Math.ceil(length / pageSize) }, (_, i) =>
        (pages[i] ?? new Uint8Array(pageSize)).subarray(0, Math.min(pageSize, length - i * pageSize))), { type: 'video/mp4' })
    },
    clear() { pages.length = 0; length = 0 },
  }
}

export function openBrowserMp4(canvas: LayerCanvasSurface, config: Mp4Config & { maxBytes: number }): Promise<BrowserMp4Sink<Blob>>
export function openBrowserMp4(canvas: LayerCanvasSurface, config: Mp4Config & { maxBytes?: undefined }): Promise<BrowserMp4Sink<ArrayBuffer>>
export async function openBrowserMp4(canvas: LayerCanvasSurface, config: Mp4Config): Promise<BrowserMp4Sink<ArrayBuffer | Blob>> {
  const { AudioBufferSource, BufferTarget, CanvasSource, Mp4OutputFormat, Output, QUALITY_HIGH, StreamTarget } = await import('mediabunny')
  const support = await canEncodeBrowserMp4(config)
  if (!support.supported) throw new Error(support.reason ?? 'MP4 encoding is unavailable.')
  const storage = config.maxBytes ? boundedStorage(config.maxBytes) : null
  const buffer = storage ? null : new BufferTarget()
  const target = storage ? new StreamTarget(new WritableStream({ write: storage.write })) : buffer!
  const output = new Output({ format: new Mp4OutputFormat(storage ? { fastStart: false } : undefined), target })
  const source = new CanvasSource(canvas, { codec: 'avc', bitrate: config.maxBytes ? 5_000_000 : QUALITY_HIGH,
    fullCodecString: config.maxBytes ? await layerCodec(config) : undefined, keyFrameInterval: 2 })
  output.addVideoTrack(source, { frameRate: config.fps })
  const audio = config.withAudio ? new AudioBufferSource({ codec: 'aac', bitrate: 160_000 }) : null
  if (audio) output.addAudioTrack(audio)
  try { await output.start() }
  catch (error) { await output.cancel().catch(() => {}); throw error }
  return {
    addFrame: (time, duration) => source.add(time, duration),
    addAudio: audioBuffer => audio?.add(audioBuffer) ?? Promise.resolve(),
    async finish() {
      await output.finalize()
      if (storage) {
        const file = storage.file()
        storage.clear()
        return file
      }
      if (!buffer?.buffer) throw new Error('The encoder did not produce a file.')
      return buffer.buffer
    },
    async cancel() {
      try { await output.cancel() }
      finally { storage?.clear() }
    },
  }
}
