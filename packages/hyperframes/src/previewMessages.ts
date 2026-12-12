export interface PreviewStatus { type: 'hf:status'; nonce: string; currentTime: number; duration: number; ready: boolean; playing: boolean }

export function readPreviewStatus(event: Pick<MessageEvent, 'source' | 'origin' | 'data'>, frame: Window | null, nonce: string): PreviewStatus | null {
  if (!frame || event.source !== frame || event.origin !== 'null') return null
  const data = event.data as PreviewStatus | null
  if (!data || data.type !== 'hf:status' || data.nonce !== nonce || typeof data.ready !== 'boolean' || typeof data.playing !== 'boolean' || !Number.isFinite(data.currentTime) || !Number.isFinite(data.duration) || data.duration < 0 || data.duration > 30.05 || data.currentTime < 0 || data.currentTime > data.duration + 0.05) return null
  return data
}
