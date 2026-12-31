export interface TranscriptWord {
  text: string
  /** Detik relatif terhadap awal media segment. */
  start: number
  end: number
}

export const CAPTION_FONTS = [
  { label: 'Arial', value: 'Arial, sans-serif' },
  { label: 'Inter', value: '"Inter", Arial, sans-serif', weight: 700 },
  { label: 'Archivo Black', value: '"Archivo Black", Arial, sans-serif', weight: 400 },
  { label: 'Space Grotesk', value: '"Space Grotesk", Arial, sans-serif', weight: 700 },
  { label: 'Playfair Display', value: '"Playfair Display", Georgia, serif', weight: 700 },
  { label: 'JetBrains Mono', value: '"JetBrains Mono", monospace', weight: 700 },
] as const

export const DEFAULT_CAPTION_WRAP = { width: 0.88, lines: 2 }

export interface EditSpecV1 {
  version: 1
  output: {
    width: 1080 | 1920
    height: 1080 | 1920
    frameRate: 30
  }
  crop: {
    mode: 'cover'
    focusX: number
    focusY: number
    zoom: number
  }
  captions: {
    enabled: boolean
    fitToVideo?: boolean
    positionY: number
    fontSize: number
    fontFamily: string
    textColor: string
    activeColor: string
    backgroundColor: string
    maxWordsPerLine: number
    wrap?: { width: number; lines: number }
  }
}

export const DEFAULT_EDIT_SPEC: EditSpecV1 = {
  version: 1,
  output: { width: 1080, height: 1920, frameRate: 30 },
  crop: { mode: 'cover', focusX: 0.5, focusY: 0.5, zoom: 1 },
  captions: {
    enabled: true,
    fitToVideo: true,
    positionY: 0.78,
    fontSize: 76,
    fontFamily: 'Arial, sans-serif',
    textColor: '#FFFFFF',
    activeColor: '#FFE600',
    backgroundColor: '#000000B3',
    maxWordsPerLine: 5,
  },
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function number(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? Math.min(Math.max(parsed, min), max) : fallback
}

function color(value: unknown, fallback: string): string {
  return typeof value === 'string' && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(value)
    ? value.toUpperCase()
    : fallback
}

export function normalizeEditSpec(input: unknown): EditSpecV1 {
  const root = object(input)
  const crop = object(root.crop)
  const captions = object(root.captions)
  const wrap = object(captions.wrap)
  const output = object(root.output)
  const supportedOutput = typeof output.width === 'number' && typeof output.height === 'number' && ['1080x1920', '1920x1080', '1080x1080'].includes(`${output.width}x${output.height}`)
  return {
    version: 1,
    output: supportedOutput ? { width: output.width as 1080 | 1920, height: output.height as 1080 | 1920, frameRate: 30 } : { ...DEFAULT_EDIT_SPEC.output },
    crop: {
      mode: 'cover',
      focusX: number(crop.focusX, DEFAULT_EDIT_SPEC.crop.focusX, 0, 1),
      focusY: number(crop.focusY, DEFAULT_EDIT_SPEC.crop.focusY, 0, 1),
      zoom: number(crop.zoom, DEFAULT_EDIT_SPEC.crop.zoom, 1, 3),
    },
    captions: {
      fitToVideo: captions.fitToVideo !== false,
      enabled:
        typeof captions.enabled === 'boolean'
          ? captions.enabled
          : DEFAULT_EDIT_SPEC.captions.enabled,
      positionY: number(
        captions.positionY,
        DEFAULT_EDIT_SPEC.captions.positionY,
        0.15,
        0.9,
      ),
      fontSize: Math.round(
        number(captions.fontSize, DEFAULT_EDIT_SPEC.captions.fontSize, 32, 140),
      ),
      fontFamily:
        typeof captions.fontFamily === 'string' && captions.fontFamily.trim().length <= 80
          ? captions.fontFamily.trim() || DEFAULT_EDIT_SPEC.captions.fontFamily
          : DEFAULT_EDIT_SPEC.captions.fontFamily,
      textColor: color(captions.textColor, DEFAULT_EDIT_SPEC.captions.textColor),
      activeColor: color(captions.activeColor, DEFAULT_EDIT_SPEC.captions.activeColor),
      backgroundColor: color(
        captions.backgroundColor,
        DEFAULT_EDIT_SPEC.captions.backgroundColor,
      ),
      maxWordsPerLine: Math.round(
        number(
          captions.maxWordsPerLine,
          DEFAULT_EDIT_SPEC.captions.maxWordsPerLine,
          2,
          8,
        ),
      ),
      ...(captions.wrap && typeof captions.wrap === 'object' && !Array.isArray(captions.wrap) ? {
        wrap: {
          width: number(wrap.width, DEFAULT_CAPTION_WRAP.width, 0.45, 0.92),
          lines: Math.round(number(wrap.lines, DEFAULT_CAPTION_WRAP.lines, 1, 3)),
        },
      } : {}),
    },
  }
}
