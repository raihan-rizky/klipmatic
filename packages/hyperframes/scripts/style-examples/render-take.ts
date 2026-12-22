import { createLayerCanvasRenderer, layerCanvasContext } from '../../src/layer-canvas'
import { canvasLayerGeometry, type CanvasBounds } from '../../src/layer-canvas-geometry'
import { compileLayerBundle } from '../../src/layer-bundle'
import type { BundleAsset } from '../../src/contracts'
import { parseComposition, type Composition } from '../../src/layers'
import { type FramePair, referenceLimits, REVIEW_TILE_SIZE, reviewPixels } from './review-pixels'

// Worker proof uses the production painter and font files. Paint in the final aspect ratio before sampling.
interface Payload {
  scene: unknown
  groups: string[]
  assets: BundleAsset[]
  fonts: {family: string; weight: number; data: string}[]
  visualSubject: boolean
  reference: { data: string; tiles: number; minimumMovingArea?: number }
}
declare global { interface Window { referenceTake: Payload } }

function report(id: string, content: string) {
  const result = document.createElement('pre')
  result.id = id
  result.textContent = content
  document.body.replaceChildren(result)
}

async function readLimits(reference: Payload['reference'], context: CanvasRenderingContext2D) {
  const image = new Image()
  image.src = 'data:image/jpeg;base64,' + reference.data
  await image.decode()
  const width = image.naturalWidth / reference.tiles
  const height = image.naturalHeight / 2
  const row = (y: number) => Array.from({ length: reference.tiles }, (_, x) => {
    context.drawImage(image, x * width, y * height, width, height, 0, 0, REVIEW_TILE_SIZE, REVIEW_TILE_SIZE)
    return context.getImageData(0, 0, REVIEW_TILE_SIZE, REVIEW_TILE_SIZE)
  })
  return referenceLimits(row(0), row(1), reference.minimumMovingArea)
}

function excludeLabel(mask: Uint8Array, bounds: CanvasBounds, width: number, height: number) {
  const left = Math.max(0, Math.floor(bounds.x * REVIEW_TILE_SIZE / width) - 1)
  const top = Math.max(0, Math.floor(bounds.y * REVIEW_TILE_SIZE / height) - 1)
  const right = Math.min(REVIEW_TILE_SIZE, Math.ceil((bounds.x + bounds.width) * REVIEW_TILE_SIZE / width) + 1)
  const bottom = Math.min(REVIEW_TILE_SIZE, Math.ceil((bounds.y + bounds.height) * REVIEW_TILE_SIZE / height) + 1)
  if (right <= left) return
  for (let y = top; y < bottom; y++) mask.fill(1, y * REVIEW_TILE_SIZE + left, y * REVIEW_TILE_SIZE + right)
}

async function run({scene: raw, groups, assets, fonts, visualSubject, reference}: Payload) {
  const paths = Object.fromEntries(assets.map(asset => [asset.path.split('/').at(-1)!.split('.')[0]!, asset.path]))
  let scene: Composition
  try {
    scene = parseComposition(raw)
    compileLayerBundle(scene,assets,paths)
  } catch {
    report('invalid-scene','The candidate exceeds the composition contract.')
    return
  }
  await Promise.all(fonts.map(async font => {
    const face = new FontFace(font.family, Uint8Array.from(atob(font.data), c => c.charCodeAt(0)), {weight: String(font.weight)})
    document.fonts.add(await face.load())
  }))
  const images = new Map<string, HTMLImageElement>()
  await Promise.all(assets.map(async asset => {
    const image = new Image()
    image.src = 'data:' + asset.mimeType + ';base64,' + asset.base64
    await image.decode()
    images.set(asset.path.split('/').at(-1)!.split('.')[0]!, image)
  }))
  const canvas = document.createElement('canvas')
  canvas.width = scene.output.width; canvas.height = scene.output.height
  const analysis = document.createElement('canvas')
  analysis.width = analysis.height = REVIEW_TILE_SIZE
  const analysisContext = analysis.getContext('2d', { willReadFrequently: true })!
  analysisContext.imageSmoothingQuality = 'high'
  const limits = await readLimits(reference, analysisContext)
  const renderer = createLayerCanvasRenderer(layerCanvasContext(canvas), scene, { image: id => images.get(id) })
  const strips: Array<string | null> = []
  const movingPairs: Record<string, FramePair[]> = {}
  const failures: Record<string, {reason: string; layers?: string[]}> = {}
  const labels = new Set(visualSubject ? scene.layers.filter(layer => layer.kind === 'text').map(label => label.id) : [])
  try {
    const overflowing = new Set(renderer.textReviewIds())
    const ratio = 320 / Math.max(canvas.width, canvas.height)
    const w = Math.round(canvas.width * ratio), h = Math.round(canvas.height * ratio)
    for (const id of groups) {
      const group = scene.groups.find(group => group.id === id)
      if (!group) throw new Error('Review scene is missing.')
      const overflow = scene.layers.filter(layer => overflowing.has(layer.id) &&
        (layer.groupId === id || (!layer.groupId && layer.end > group.start && layer.start < group.end)))
      if (overflow.length) {
        failures[id] = { reason: 'text-review', layers: overflow.map(layer => layer.id) }
        strips.push(null)
        continue
      }
      const sheet = document.createElement('canvas')
      sheet.width = w * 5; sheet.height = h
      const ctx = sheet.getContext('2d')!
      const frames: ImageData[] = []
      const mask = new Uint8Array(REVIEW_TILE_SIZE ** 2)
      for (const [i, at] of [.04, .22, .46, .70, .93].entries()) {
        const frame = group.start + Math.floor((group.end-group.start-1)*at)
        renderer.draw(frame)
        ctx.drawImage(canvas, i*w, 0, w, h)
        analysisContext.clearRect(0, 0, REVIEW_TILE_SIZE, REVIEW_TILE_SIZE)
        analysisContext.drawImage(canvas, 0, 0, REVIEW_TILE_SIZE, REVIEW_TILE_SIZE)
        frames.push(analysisContext.getImageData(0, 0, REVIEW_TILE_SIZE, REVIEW_TILE_SIZE))
        if (labels.size) {
          for (const hit of canvasLayerGeometry(scene, frame, { hasImage: id => images.has(id) })) {
            if (labels.has(hit.id)) excludeLabel(mask, hit.bounds, canvas.width, canvas.height)
          }
        }
      }
      const review = reviewPixels(frames, limits, mask)
      if (review.failure) {
        failures[id] = { reason: review.failure }
        strips.push(null)
        continue
      }
      movingPairs[id] = review.movingPairs
      strips.push(sheet.toDataURL('image/jpeg', .87).split(',')[1]!)
    }
  } finally { renderer.dispose() }
  report('frames', JSON.stringify({ strips, movingPairs, failures }))
}
// Let Chromium report navigation ready before starting the synchronous canvas draws.
window.addEventListener('load', () => {
  void run(window.referenceTake).catch(() => report('render-error','Frame rendering failed.'))
}, { once: true })
