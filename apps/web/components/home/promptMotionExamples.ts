import { insertLayerStyle } from '../../../../packages/hyperframes/src/layer-styles'
import { createComposition, type Composition, type Layer, type LayerBase, type LayerEffect, type TextLayer } from '../../../../packages/hyperframes/src/layers'
import { ring } from './prompt3d/state'

const palette = {
  black: '#11120e',
  olive: '#272d20',
  lime: '#d6ff3f',
  cream: '#f5f1df',
  muted: '#a3a48a',
  guide: '#525644',
}
export const MOTION_OUTPUT = { width: 1080, height: 1920, fps: 30, duration: 10 } as const
export const MOTION_LOOP_FRAMES = 120
export const MOTION_POSTER_FRAME = 57

type Box = [x: number, y: number, width: number, height: number]
type EffectLayer = Extract<Layer, { kind: 'effect' }>

function base(id: string, [x, y, width, height]: Box, start = 0, end = MOTION_OUTPUT.duration * MOTION_OUTPUT.fps): LayerBase {
  return { id, name: id, x, y, width, height, start, end, opacity: 1, hidden: false, groupId: null }
}

function text(id: string, copy: string, box: Box, size: number, color = palette.cream, start = 0): TextLayer {
  return { ...base(id, box, start), kind: 'text', text: copy, size, color, align: 'left', weight: 900, font: 'Barlow' }
}

function shape(id: string, box: Box, color: string, kind: 'rectangle' | 'ellipse' = 'rectangle', start = 0): Layer {
  return { ...base(id, box, start), kind: 'shape', shape: kind, color }
}

function animate(effect: LayerEffect, targetId: string, start: number, end: number): EffectLayer {
  return { ...base(targetId + '-motion', [0, 0, 1, 1], start, end), kind: 'effect', effect, targetId, intensity: 1 }
}

function sample(name: string, prompt: string, scene: Composition, cue: EffectLayer) {
  const { kind, effect, targetId, start, end } = cue
  return { renderer: 'layers' as const, name, prompt, scene, excerpt: JSON.stringify({ kind, effect, targetId, start, end }, null, 2) }
}

function example(name: string, prompt: string, color: string, layers: Layer[], cue: EffectLayer) {
  return sample(name, prompt, {
    version: 1,
    output: MOTION_OUTPUT,
    groups: [],
    layers: [{ ...base('background', [0, 0, 1, 1]), kind: 'background', color }, ...layers, cue],
  }, cue)
}

function bauhausSample() {
  const source = insertLayerStyle(createComposition(MOTION_OUTPUT), 'bauhaus-shapes', 'bauhaus', 0, 'separate')
  const colors: Record<string, string> = {
    'bauhaus-back': palette.cream, 'bauhaus-disk': palette.lime,
    'bauhaus-square': palette.olive, 'bauhaus-triangle': palette.muted, 'bauhaus-title': palette.black,
  }
  const scene = {
    ...source,
    layers: source.layers.map(layer => 'color' in layer && colors[layer.id] ? { ...layer, color: colors[layer.id]! } : layer),
  }
  const motion = source.layers.find((layer): layer is EffectLayer => layer.kind === 'effect')!
  return sample('Bauhaus Shapes', 'Susun tiga bentuk geometris dan buat lingkaran memantul masuk.', scene, motion)
}

export const promptMotionExamples = [
  example('Tipografi kinetik',
    'Buat judul “Ide jadi gerak.” Naikkan dua baris bergantian dan warnai “gerak” dengan lime.',
    palette.olive, [
      shape('garis', [.10, .27, .16, .012], palette.lime),
      text('judul-awal', 'Ide jadi', [.10, .34, .82, .15], .217),
      text('judul-lanjut', 'gerak.', [.10, .49, .83, .19], .285, palette.lime, 8),
      animate('rise', 'judul-lanjut', 8, 52),
    ], animate('rise', 'judul-awal', 0, 39)),
  {
    renderer: 'webgl',
    name: 'Bauhaus 3D',
    prompt: 'Putar cincin lime mengelilingi kristal di atas alas logam. Gunakan cahaya studio yang lembut.',
    excerpt: JSON.stringify({ radius: ring.radius, tube: ring.tube, turns: ring.turns }, null, 2),
  } as const,
  example('Grafik batang',
    'Animasikan empat batang naik bergantian. Buat batang terakhir berwarna lime.',
    palette.black, [
      text('judul', 'Data contoh', [.09, .16, .86, .17], .154),
      shape('garis-atas', [.09, .46, .82, .004], palette.guide),
      shape('garis-tengah', [.09, .60, .82, .004], palette.guide),
      shape('garis-dasar', [.09, .76, .82, .004], palette.muted),
      ...[.18, .29, .24, .39].flatMap((height, index) => {
        const id = 'batang-' + (index + 1)
        const start = 4 + index * 7
        return [
          shape(id, [.11 + index * .20, .76 - height, .14, height], index === 3 ? palette.lime : palette.cream, 'rectangle', start),
          ...(index === 3 ? [] : [animate('snap', id, start, start + 26)]),
        ]
      }),
    ], animate('snap', 'batang-4', 25, 51)),
  bauhausSample(),
  example('Label nama',
    'Tampilkan nama “Rani” dan peran “Pembawa acara” dengan sapuan dari kiri.',
    palette.olive, [
      shape('bidang', [.19, .19, .68, .3825], palette.black, 'ellipse'),
      shape('papan-nama', [.075, .63, .83, .18], palette.cream, 'rectangle', 8),
      shape('penanda', [.075, .63, .028, .18], palette.lime, 'rectangle', 12),
      text('nama', 'Rani', [.139, .655, .72, .09], .17, palette.black, 14),
      text('peran', 'Pembawa acara', [.145, .744, .72, .056], .076, palette.black, 21),
      animate('focus', 'nama', 14, 46),
      animate('focus', 'peran', 21, 53),
    ], animate('wipe', 'papan-nama', 8, 40)),
  example('Transisi adegan',
    'Buka dengan “Adegan A”. Sapuan lime mengganti layar dan menampilkan “Adegan B”.',
    palette.olive, [
      text('adegan-a', 'Adegan\nA', [.11, .35, .81, .28], .19),
      shape('bidang-b', [0, 0, 1, 1], palette.lime, 'rectangle', 20),
      text('adegan-b', 'Adegan\nB', [.11, .35, .81, .28], .19, palette.black, 45),
      animate('rise', 'adegan-b', 45, 78),
    ], animate('wipe', 'bidang-b', 20, 48)),
]
