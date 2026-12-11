export interface OutputSettings {
  width: number
  height: number
  fps: 30
  duration: 10 | 15 | 30
}

export interface BundleAsset {
  path: string
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp'
  sha256: string
  base64: string
}

export interface SourceBundle {
  version: 1
  files: Record<string, string>
  assets: BundleAsset[]
  output: OutputSettings
}

export interface RenderRequest {
  bundle: SourceBundle
  stage: 'validate' | 'render'
}

export interface RenderProbe {
  width: number
  height: number
  fps: number
  duration: number
  codec: string
  pixelFormat: string
  hasAudio: boolean
}

export interface RenderResult {
  sourceHash: string
  resolvedStyle: { palette: string[]; fontFamilies: string[] }
  poster: { base64: string; mimeType: 'image/png' }
  probe?: RenderProbe
  video?: { base64: string; sha256: string; bytes: number; mimeType: 'video/mp4' }
}

export const DEFAULT_OUTPUT: OutputSettings = { width: 1080, height: 1920, fps: 30, duration: 15 }
