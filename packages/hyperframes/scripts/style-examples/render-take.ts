import { createLayerCanvasRenderer, layerCanvasContext } from '../../src/layer-canvas'
import { compileLayerBundle } from '../../src/layer-bundle'
import type { BundleAsset } from '../../src/contracts'
import { parseComposition, type Composition } from '../../src/layers'

// Worker proof uses the production painter and font files. Paint in the final aspect ratio before sampling.
interface Payload {
  scene: unknown
  groups: string[]
  assets: BundleAsset[]
  fonts: {family: string; weight: number; data: string}[]
  checkSubjectMotion: boolean
}
declare global { interface Window { referenceTake: Payload } }

function report(id: string, content: string) {
  const result = document.createElement('pre')
  result.id = id
  result.textContent = content
  document.body.replaceChildren(result)
}

async function run({scene: raw, groups, assets, fonts, checkSubjectMotion}: Payload) {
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
  const renderer = createLayerCanvasRenderer(layerCanvasContext(canvas), scene, { image: id => images.get(id) })
  const strips: string[] = []
  try {
    const overflow = renderer.textReviewIds()
    if (overflow.length) {
      report('text-review',JSON.stringify(overflow))
      return
    }
    const ratio = 320 / Math.max(canvas.width, canvas.height)
    const w = Math.round(canvas.width * ratio), h = Math.round(canvas.height * ratio)
    for (const id of groups) {
      const group = scene.groups.find(group => group.id === id)
      if (!group) throw new Error('Review scene is missing.')
      const sheet = document.createElement('canvas')
      sheet.width = w * 5; sheet.height = h
      const ctx = sheet.getContext('2d')!
      for (const [i, at] of [.04, .22, .46, .70, .93].entries()) {
        renderer.draw(group.start + Math.floor((group.end-group.start-1)*at))
        ctx.drawImage(canvas, i*w, 0, w, h)
      }
      // A wrongly oriented, invisible or fully occluded rig can have valid pose keys.
      // Count actual changed artwork pixels outside subtitle boxes before requesting judgment.
      const members = scene.layers.filter(layer => layer.groupId === id)
      if (checkSubjectMotion) {
        const mask = new Uint8Array(w*h)
        for (const label of members) {
          if (label.kind !== 'text' || !label.subtitleAnimation || label.hidden) continue
          for (let y=Math.max(0,Math.floor(label.y*h)-2); y<Math.min(h,Math.ceil((label.y+label.height)*h)+2); y++)
            mask.fill(1,y*w+Math.max(0,Math.floor(label.x*w)-2),y*w+Math.min(w,Math.ceil((label.x+label.width)*w)+2))
        }
        const pixels = ctx.getImageData(0,0,sheet.width,h).data
        let changed = 0
        for (let y=0; y<h && changed<8; y++) for (let x=0; x<w && changed<8; x++) {
          if (mask[y*w+x]) continue
          const first = 4*(y*sheet.width+x)
          for (let i=1; i<5; i++) {
            const next = first + i*w*4
            if ([0,1,2].some(channel => Math.abs(pixels[next+channel]!-pixels[first+channel]!)>8)) { changed++; break }
          }
        }
        if (changed<8) { report('still-shot',id); return }
      }
      strips.push(sheet.toDataURL('image/jpeg', .87).split(',')[1]!)
    }
  } finally { renderer.dispose() }
  report('frames',JSON.stringify(strips))
}
run(window.referenceTake).catch(() => report('render-error','Frame rendering failed.'))
