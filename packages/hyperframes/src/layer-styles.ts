import { makeLayer, parseComposition, type Composition, type Layer, type LayerEffect, type LayerGroup, type Presentation } from './layers'

const lemo = 'https://github.com/lemomo-ai/lemo-opuscar/blob/2ef41cca9a9330c96c00ec0d8d40807b4b062bb4/'
const hyperframes = 'https://github.com/heygen-com/hyperframes/blob/01415e27c87b93f167ad17b7b84b7a2fca2f04cd/registry/'
const animate = 'https://github.com/animate-css/animate.css/blob/ab5fe9dae4fdb936eee698ce1850a263008f0a99/source/'

interface LayerStyle {
  id: string
  name: string
  description: string
  repository: string
  source?: string
  license?: 'MIT' | 'Apache-2.0'
  reference?: string
  effect?: LayerEffect
}

export const LAYER_STYLES: readonly LayerStyle[] = [
  { id: 'quote-callout', name: 'Quote Callout', description: 'A serif quote card that slides across the upper part of the video.', repository: 'Klipmatic',
    reference: 'https://www.youtube.com/shorts/_HU37rX4G1U' },
  { id: 'number-callout', name: 'Number Callout', description: 'An animated number and a short label for a figure or step.', repository: 'Klipmatic',
    reference: 'https://www.trymacrostudio.com/library/ali-abdaal/5-lessons-from-atomic-habits-in-under-60-seconds' },
  { id: 'swiss-motion', name: 'Swiss Motion Graphics', description: 'Bold type, a precise grid, and a red accent.', repository: 'Lemo OpusCar', source: lemo + 'styles/swiss-motion/demo/film.js', license: 'MIT' },
  { id: 'bauhaus-shapes', name: 'Bauhaus Shapes', description: 'Geometric shapes and primary colors for a title or intro.', repository: 'Lemo OpusCar', source: lemo + 'styles/bauhaus-shapes/demo/film.js', license: 'MIT' },
  { id: 'caption-news', name: 'Caption News', description: 'A headline and caption laid over an image.', repository: 'Lemo OpusCar', source: lemo + 'styles/caption-news/demo/main.js', license: 'MIT' },
  { id: 'clean-bar', name: 'Clean Bar Lower Third', description: 'A name and role card with a colored accent.', repository: 'HyperFrames', source: hyperframes + 'blocks/lt-clean-bar/lt-clean-bar.html', license: 'Apache-2.0' },
  { id: 'kinetic-type', name: 'Kinetic Type', description: 'Letters rise into place one at a time.', repository: 'HyperFrames', source: hyperframes + 'components/bottom-up-letters/bottom-up-letters.html', license: 'Apache-2.0', effect: 'rise' },
  { id: 'soft-focus', name: 'Soft Focus', description: 'Words come into focus as they appear.', repository: 'HyperFrames', source: hyperframes + 'components/blur-in/blur-in.html', license: 'Apache-2.0', effect: 'focus' },
  { id: 'analog-film', name: 'Analog Film', description: 'Moving film grain across the composition.', repository: 'HyperFrames', source: hyperframes + 'components/grain-overlay/grain-overlay.html', license: 'Apache-2.0', effect: 'grain' },
  { id: 'bounce-in', name: 'Bounce In', description: 'A short bounce brings a layer into view.', repository: 'Animate.css', source: animate + 'bouncing_entrances/bounceIn.css', license: 'MIT', effect: 'bounce' },
  { id: 'heartbeat', name: 'Heartbeat', description: 'Two quick scale pulses on a layer or group.', repository: 'Animate.css', source: animate + 'attention_seekers/heartBeat.css', license: 'MIT', effect: 'heartbeat' },
]

export function findLayerStyle(id: string): LayerStyle | undefined {
  return LAYER_STYLES.find(style => style.id === id)
}

export function insertLayerStyle(
  scene: Composition, styleId: string, instance: string, frame: number, presentation: Presentation, targetId: string | null = null,
): Composition {
  const style = findLayerStyle(styleId)
  if (!style) throw new Error('Gaya ini tidak tersedia.')
  const frames = scene.output.duration * scene.output.fps
  const start = Math.min(frames - 1, Math.max(0, Math.round(frame)))
  const end = style.id === 'clean-bar' ? Math.min(frames, start + 144) : frames
  const groupId = instance + '-style'
  const portrait = scene.output.height > scene.output.width
  const text = (slot: string, name: string, copy: string, x: number, y: number, width: number, size: number, color: string, font = 'Inter', weight: 400 | 700 = 700): Layer => ({
    ...makeLayer('text', instance + '-' + slot, start, end), kind: 'text', name, text: copy, groupId,
    x, y, width, height: Math.min(.85, Math.max(.08, size * 3)), size, color, font, weight, align: 'left',
  })
  const image = (slot: string, x: number, y: number, width: number, height: number): Layer => ({
    ...makeLayer('image', instance + '-' + slot, start, end), kind: 'image', name: 'Gambar', groupId,
    x, y, width, height, assetId: null, fit: 'cover',
  })
  const shape = (slot: string, name: string, kind: 'rectangle' | 'ellipse' | 'triangle' | 'grid' | 'shade', color: string, x: number, y: number, width: number, height: number): Layer => ({
    ...makeLayer('shape', instance + '-' + slot, start, end), kind: 'shape', shape: kind, color, name, groupId, x, y, width, height,
  })
  const effect = (slot: string, name: string, motion: LayerEffect, target: string | null, intensity: number, group: string | null = groupId): Layer => ({
    ...makeLayer('effect', instance + '-' + slot, start, motion === 'grain' ? end : Math.min(end, start + 40)),
    kind: 'effect', effect: motion, targetId: target, intensity, name, groupId: group,
  })
  if (style.effect) {
    return parseComposition({ ...scene, layers: [...scene.layers, effect('effect', style.name, style.effect, targetId, style.effect === 'grain' ? .28 : .8, null)] })
  }
  const backing = (color: string): Layer => ({
    ...makeLayer('background', instance + '-back', start, end), kind: 'background', groupId, color,
  })
  const group: LayerGroup = {
    id: groupId, name: style.name, styleId, presentation, start, end, x: 0, y: 0, opacity: 1, hidden: false, scale: 1,
  }
  let layers: Layer[]
  switch (styleId) {
    case 'quote-callout': {
      const cardWidth = portrait ? .84 : .6
      const cardHeight = portrait ? .22 : .29
      layers = [
        { ...shape('card', 'Kartu kutipan', 'rectangle', '#151810', .08, .15, cardWidth, cardHeight), opacity: .94 },
        shape('rule', 'Garis kutipan', 'rectangle', '#d6ff3f', .08, .15, .008, cardHeight),
        text('quote', 'Kutipan', 'Keputusan kecil mengubah hasil.', .12, .183, cardWidth - .08, .063, '#fff4df', 'Playfair Display'),
        effect('motion', 'Sapuan kutipan', 'wipe', groupId, .85),
      ]
      break
    }
    case 'number-callout': {
      const cardWidth = portrait ? .73 : .5
      const cardHeight = portrait ? .13 : .185
      const numberWidth = portrait ? .24 : .16
      layers = [
        shape('card', 'Kartu angka', 'rectangle', '#151810', .08, .17, cardWidth, cardHeight),
        shape('tab', 'Latar angka', 'rectangle', '#d6ff3f', .08, .17, numberWidth, cardHeight),
        text('number', 'Angka', '03', .103, .185, numberWidth - .04, .112, '#151810', 'Space Grotesk'),
        text('label', 'Label angka', 'Langkah praktis', .101 + numberWidth, .207, cardWidth - numberWidth - .045, .041, '#fff4df'),
        effect('motion', 'Angka masuk', 'rise', instance + '-number', .78),
      ]
      break
    }
    case 'swiss-motion':
      layers = [
        backing('#f3f0e8'), { ...shape('grid', 'Kisi', 'grid', '#ada79c', .07, .085, .86, .83), opacity: .53 },
        text('title', 'Judul', 'Bentuk mengikuti ide.', .11, .31, .74, portrait ? .11 : .092, '#1b1916', 'Archivo'),
        text('detail', 'Keterangan', 'Ruang, ritme, dan tipografi', .12, portrait ? .66 : .72, .73, .041, '#504c44', 'Archivo'),
        shape('dot', 'Aksen', 'ellipse', '#d61d2d', .73, .14, .15, portrait ? .084 : .17),
        effect('motion', 'Gerak judul', 'snap', instance + '-title', .9),
      ]
      break
    case 'bauhaus-shapes':
      layers = [
        backing('#f1dec1'), shape('disk', 'Lingkaran merah', 'ellipse', '#cc3427', .13, .15, .38, portrait ? .22 : .51),
        shape('square', 'Bidang biru', 'rectangle', '#224d89', .48, .34, .35, portrait ? .22 : .41),
        shape('triangle', 'Segitiga kuning', 'triangle', '#efb52b', .59, .115, .27, portrait ? .18 : .28),
        text('title', 'Judul', 'Irama bentuk', .12, .72, .78, .09, '#171917', 'Archivo Black', 400),
        effect('motion', 'Gerak bentuk', 'bounce', instance + '-disk', .8),
      ]
      break
    case 'caption-news':
      layers = [
        backing('#181813'), image('photo', 0, 0, 1, 1),
        shape('shade', 'Bayangan', 'shade', '#13130f', 0, .38, 1, .62),
        shape('accent', 'Aksen', 'rectangle', '#ffc842', .09, .63, .12, .007),
        text('headline', 'Judul berita', 'Cerita hari ini', .09, .67, .82, .08, '#faf4e7'),
        text('caption', 'Keterangan', 'Tambahkan keterangan di sini.', .09, .83, .82, .035, '#faf4e7'),
        effect('motion', 'Gerak judul', 'snap', instance + '-headline', .6),
      ]
      break
    default:
      layers = [
        shape('card', 'Kartu', 'rectangle', '#f7f5ef', .07, .73, portrait ? .83 : .57, .17),
        shape('tab', 'Aksen', 'rectangle', '#dc5231', .07, .73, .014, .17),
        text('name', 'Nama', 'Nama narasumber', .108, .747, portrait ? .74 : .52, .049, '#151922'),
        text('role', 'Peran', 'Peran atau topik', .11, .825, .49, .03, '#454e5d'),
        effect('motion', 'Sapuan masuk', 'wipe', groupId, .9),
      ]
  }
  return parseComposition({ ...scene, groups: [...scene.groups, group], layers: [...scene.layers, ...layers] })
}
