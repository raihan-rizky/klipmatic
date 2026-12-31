import { DEFAULT_EDIT_SPEC } from './types'

export const CLIP_STYLE_PRESETS = [
  { id: 'violet-marker', label: 'Violet Marker', description: 'Sapuan spidol menggarisbawahi kata yang sedang diucapkan.', motion: true, accent: '#AC77FF' },
  { id: 'neon-punch', label: 'Neon Punch', description: 'Kata kunci tampil dalam huruf kapital dengan gradasi merah muda ke emas.', motion: true, accent: '#FFDA79' },
  { id: 'gold-serif', label: 'Gold Serif', description: 'Kata kunci memakai huruf serif miring berwarna emas.', motion: true, accent: '#F6CB73' },
  { id: 'karaoke-pop', label: 'Karaoke Pop', description: 'Kata aktif naik singkat. Cocok untuk potongan dialog.', motion: true },
  { id: 'clean-subtitles', label: 'Clean Subtitles', description: 'Subtitle putih tanpa sorotan kata. Cocok untuk wawancara.', motion: false },
  { id: 'editorial-quote', label: 'Editorial Quote', description: 'Teks rata kiri dengan aksen garis. Cocok untuk kutipan.', motion: false },
  { id: 'word-highlight', label: 'Word Highlight', description: 'Kotak warna mengikuti kata yang diucapkan.', motion: true },
  { id: 'word-wipe', label: 'Word Wipe', description: 'Kata tersingkap dari kiri mengikuti ucapan.', motion: true },
  { id: 'editorial-emphasis', label: 'Editorial Emphasis', description: 'Kata baru muncul perlahan dengan sedikit pergeseran.', motion: true },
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

export const CLIP_VIDEO_LOOKS = [
  { id: 'studio-stack', label: 'Studio Stack', description: 'Tampilan lebar dan dekat dalam dua kartu beraksen ungu.', graphic: 'Kartu kutipan' },
  { id: 'neon-cut', label: 'Neon Cut', description: 'Potongan dekat, kisi neon, dan sapuan warna saat berganti bagian.', graphic: 'Kartu judul' },
  { id: 'film-strip', label: 'Filmstrip', description: 'Bingkai film dengan dua cuplikan detail dan transisi rana.', graphic: 'Label film' },
] as const
export type ClipVideoLookId = typeof CLIP_VIDEO_LOOKS[number]['id']

export function captionColorsForPreset<T extends { activeColor: string; backgroundColor: string }>(
  captions: T,
  previous: ClipStylePresetId | null | undefined,
  next: ClipStylePresetId | null | undefined,
): T {
  if (previous === next) return captions
  function palette(id: typeof previous) {
    const preset = CLIP_STYLE_PRESETS.find(item => item.id === id)
    return preset && 'accent' in preset
      ? { activeColor: preset.accent, backgroundColor: '#00000000' }
      : DEFAULT_EDIT_SPEC.captions
  }
  const from = palette(previous)
  const to = palette(next)
  return {
    ...captions,
    activeColor: captions.activeColor.toUpperCase() === from.activeColor ? to.activeColor : captions.activeColor,
    backgroundColor: captions.backgroundColor.toUpperCase() === from.backgroundColor ? to.backgroundColor : captions.backgroundColor,
  }
}

export interface ClipStyle {
  version: 1
  presetId: ClipStylePresetId | null
  lookId?: ClipVideoLookId
  lookMotion?: boolean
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
    captionMotion: CLIP_STYLE_PRESETS.find(item => item.id === presetId)?.motion ?? true,
    punchIn: presetId !== null && presetId !== 'clean-subtitles' && presetId !== 'editorial-quote',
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
  const lookId = CLIP_VIDEO_LOOKS.find(item => item.id === input.lookId)?.id
  const speaker = record(input.speaker)
  const defaults = createClipStyle(presetId, text(input.hook, 240))
  const style: ClipStyle = {
    ...defaults,
    frameId,
    ...(lookId ? { lookId, ...(input.lookMotion === false ? { lookMotion: false } : {}) } : {}),
    deviceFit: input.deviceFit === 'cover' ? 'cover' : 'contain',
    film: input.film === true,
    captionMotion: defaults.captionMotion && input.captionMotion !== false,
    punchIn: typeof input.punchIn === 'boolean' ? input.punchIn : defaults.punchIn,
    hookDuration: seconds(input.hookDuration, 3, 0.25, 15),
    speaker: {
      name: text(speaker.name, 72),
      role: text(speaker.role, 96),
      start: seconds(speaker.start, 0, 0, 86_400),
      duration: seconds(speaker.duration, 3, 0.25, 30),
    },
  }
  return style.lookId || style.presetId || style.frameId !== 'full' || style.film || style.punchIn || style.hook || style.speaker.name
    ? style
    : undefined
}
