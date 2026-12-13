export const CLIP_STYLE_PRESETS = [
  { id: 'word-highlight', label: 'Word Highlight' },
  { id: 'word-wipe', label: 'Word Wipe' },
  { id: 'editorial-emphasis', label: 'Editorial Emphasis' },
] as const

export const CLIP_VIDEO_FRAMES = [
  { id: 'full', label: 'Layar penuh' },
  { id: 'device-browser', label: 'Device Frame · Browser' },
  { id: 'device-phone', label: 'Device Frame · Ponsel' },
  { id: 'sketched', label: 'Sketched Frame' },
  { id: 'camcorder', label: 'Camcorder' },
] as const

export type ClipStylePresetId = typeof CLIP_STYLE_PRESETS[number]['id']
export type ClipVideoFrameId = typeof CLIP_VIDEO_FRAMES[number]['id']

export interface ClipStyle {
  version: 1
  presetId: ClipStylePresetId | null
  frameId: ClipVideoFrameId
  deviceFit: 'contain' | 'cover'
  film: boolean
  captionMotion: boolean
  punchIn: boolean
  hook: string
  hookDuration: number
  speaker: {
    name: string
    role: string
    start: number
    duration: number
  }
}

export function clipStyleLabel(presetId: ClipStylePresetId): string {
  return CLIP_STYLE_PRESETS.find(item => item.id === presetId)!.label
}

export function recommendClipStyle(title: string, hook: string): ClipStylePresetId {
  const copy = title + ' ' + hook
  if (/\b(cara|langkah|panduan|tutorial|tips|how to|steps|guide)\b/i.test(copy)) return 'word-wipe'
  if (/[!]|\b(ternyata|mengejutkan|rahasia|unexpected|surprise|shocking|secret)\b/i.test(copy)) {
    return 'word-highlight'
  }
  return 'editorial-emphasis'
}

function text(value: unknown, limit: number): string {
  return typeof value === 'string' ? value.trim().slice(0, limit) : ''
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function seconds(value: unknown, fallback: number, lower: number, upper: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(upper, Math.max(lower, value))
    : fallback
}

export function createClipStyle(presetId: ClipStylePresetId | null, hook: string): ClipStyle {
  return {
    version: 1,
    presetId,
    frameId: 'full',
    deviceFit: 'contain',
    film: false,
    captionMotion: true,
    punchIn: presetId !== null,
    hook: text(hook, 240),
    hookDuration: 3,
    speaker: { name: '', role: '', start: 0, duration: 3 },
  }
}

export function normalizeClipStyle(value: unknown): ClipStyle | undefined {
  const input = record(value)
  if (input.version !== 1) return undefined
  const presetId = CLIP_STYLE_PRESETS.find(item => item.id === input.presetId)?.id ?? null
  const frameId = CLIP_VIDEO_FRAMES.find(item => item.id === input.frameId)?.id ?? 'full'
  const speaker = record(input.speaker)
  const style: ClipStyle = {
    ...createClipStyle(presetId, text(input.hook, 240)),
    frameId,
    deviceFit: input.deviceFit === 'cover' ? 'cover' : 'contain',
    film: input.film === true,
    captionMotion: input.captionMotion !== false,
    punchIn: typeof input.punchIn === 'boolean' ? input.punchIn : presetId !== null,
    hookDuration: seconds(input.hookDuration, 3, 0.25, 15),
    speaker: {
      name: text(speaker.name, 72),
      role: text(speaker.role, 96),
      start: seconds(speaker.start, 0, 0, 86_400),
      duration: seconds(speaker.duration, 3, 0.25, 30),
    },
  }
  return style.presetId || style.frameId !== 'full' || style.film || style.punchIn || style.hook || style.speaker.name
    ? style
    : undefined
}
