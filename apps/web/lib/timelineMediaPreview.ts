type Samples = { start: number; end: number }
export type TimelineMediaPreview =
  | (Samples & { kind: 'video'; frames: string[] })
  | (Samples & { kind: 'audio'; peaks: Float32Array })

const recent: { url: string; preview: TimelineMediaPreview }[] = []

function videoEvent(video: HTMLVideoElement, event: string, signal: AbortSignal, start: () => void) {
  return new Promise<void>((resolve, reject) => {
    const finish = (error?: unknown) => {
      clearTimeout(timeout)
      video.removeEventListener(event, ready)
      video.removeEventListener('error', failed)
      signal.removeEventListener('abort', failed)
      if (error) reject(error)
      else resolve()
    }
    const ready = () => finish()
    const failed = () => finish(signal.reason ?? video.error ?? new Error('Frame video tidak tersedia'))
    const timeout = setTimeout(failed, 15000)
    video.addEventListener(event, ready, { once: true })
    video.addEventListener('error', failed, { once: true })
    signal.addEventListener('abort', failed, { once: true })
    if (signal.aborted) failed()
    else start()
  })
}

async function sampleFrames(url: string, start: number, end: number, signal: AbortSignal) {
  const video = document.createElement('video')
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Canvas tidak tersedia')
  video.muted = true
  video.playsInline = true
  video.crossOrigin = 'anonymous'
  video.preload = 'auto'
  try {
    await videoEvent(video, 'loadeddata', signal, () => { video.src = url })
    canvas.height = 64
    canvas.width = Math.max(1, Math.min(192, Math.round(64 * video.videoWidth / video.videoHeight)))
    const count = Math.max(1, Math.min(40, Math.ceil((end - start) / 1.25)))
    const frames: string[] = []
    for (let i = 0; i < count; i++) {
      signal.throwIfAborted()
      const at = Math.max(0, Math.min(video.duration - .001, start + (i + .5) / count * (end - start)))
      if (Math.abs(video.currentTime - at) > .001) {
        await videoEvent(video, 'seeked', signal, () => { video.currentTime = at })
      }
      context.drawImage(video, 0, 0, canvas.width, canvas.height)
      frames.push(canvas.toDataURL('image/jpeg', .72))
    }
    return frames
  } finally {
    video.removeAttribute('src')
    video.load()
  }
}

export function collectAudioPeaks(peaks: Float32Array, samples: Float32Array, sampleRate: number,
  timestamp: number, start: number, end: number) {
  const step = (end - start) * sampleRate / peaks.length
  const offset = (start - timestamp) * sampleRate
  const first = Math.max(0, Math.floor(-offset / step))
  const last = Math.min(peaks.length, Math.ceil((samples.length - offset) / step))
  for (let bin = first; bin < last; bin++) {
    const until = Math.min(samples.length, Math.ceil(offset + (bin + 1) * step))
    let peak = peaks[bin]!
    for (let i = Math.max(0, Math.ceil(offset + bin * step)); i < until; i++) peak = Math.max(peak, Math.abs(samples[i]!))
    peaks[bin] = peak
  }
}

async function sampleAudio(url: string, start: number, end: number, signal: AbortSignal) {
  const peaks = new Float32Array(Math.max(1, Math.min(32000, Math.ceil((end - start) * 100))))
  let decoded = false
  const read = (buffer: AudioBuffer, timestamp: number) => {
    if (!buffer.length || timestamp >= end || timestamp + buffer.duration <= start) return
    decoded = true
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
      collectAudioPeaks(peaks, buffer.getChannelData(channel), buffer.sampleRate, timestamp, start, end)
    }
  }
  if (typeof AudioDecoder !== 'undefined') {
    const { Input, ALL_FORMATS, UrlSource, AudioBufferSink } = await import('mediabunny')
    signal.throwIfAborted()
    const input = new Input({ formats: ALL_FORMATS, source: new UrlSource(url) })
    const stop = () => input.dispose()
    signal.addEventListener('abort', stop, { once: true })
    try {
      const audio = await input.getPrimaryAudioTrack()
      if (audio && await audio.canDecode()) {
        for await (const { buffer, timestamp } of new AudioBufferSink(audio).buffers(start, end)) {
          signal.throwIfAborted()
          read(buffer, timestamp)
        }
        if (decoded) return peaks
      }
    } catch {
      signal.throwIfAborted()
    } finally {
      signal.removeEventListener('abort', stop)
      input.dispose()
    }
  }
  signal.throwIfAborted()
  if (typeof OfflineAudioContext === 'undefined') throw new Error('Decoder audio tidak tersedia')
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error('Audio tidak tersedia')
  const context = new OfflineAudioContext(1, 1, 16000)
  const audio = await context.decodeAudioData(await response.arrayBuffer())
  signal.throwIfAborted()
  read(audio, 0)
  if (!decoded) throw new Error('Tidak ada sampel audio dalam bagian ini.')
  return peaks
}

export async function readTimelinePreview(url: string, kind: 'audio' | 'video', start: number, end: number,
  signal: AbortSignal): Promise<TimelineMediaPreview> {
  const match = recent.find(item => item.url === url && item.preview.kind === kind &&
    item.preview.start <= start && item.preview.end >= end)
  if (match) return match.preview
  const preview = kind === 'audio'
    ? { kind, start, end, peaks: await sampleAudio(url, start, end, signal) }
    : { kind, start, end, frames: await sampleFrames(url, start, end, signal) }
  signal.throwIfAborted()
  recent.unshift({ url, preview })
  if (recent.length > 20) recent.pop()
  return preview
}
