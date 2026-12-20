// Browser-only harness for the same canvas, bundled fonts and encoder used by the editor.
import { encodeOnCanvas } from '../lib/hyperframes/layerEncodeRuntime'
import { createLayerCanvasRenderer, layerCanvasContext } from '../../../packages/hyperframes/src/layer-canvas'
import { prepareLayerCanvasMedia } from '../../../packages/hyperframes/src/layer-canvas-media'
import { canvasLayerGeometry } from '../../../packages/hyperframes/src/layer-canvas-geometry'
import { parseComposition } from '../../../packages/hyperframes/src/layers'

window.inspectComposition = async (raw, encode) => {
  const scene = parseComposition(raw)
  const { width, height, fps } = scene.output
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  canvas.style.width = '360px'
  document.body.replaceChildren(canvas)
  const signal = new AbortController().signal
  const media = await prepareLayerCanvasMedia(scene, {}, signal)
  const renderer = createLayerCanvasRenderer(layerCanvasContext(canvas), scene, media)
  try {
    const review = renderer.textReviewIds()
    if (review.length) throw new Error('Text needs review: ' + review.join(', '))
    const scenes = scene.groups.map(group => {
      const length = group.end - group.start
      const frames = [...new Set([0, 1, Math.min(length - 1, Math.ceil(.8 * fps)), Math.floor(length / 2),
        Math.max(0, length - Math.ceil(.65 * fps)), length - 1])].sort((a, b) => a - b)
      const samples = frames.map(offset => {
        const frame = group.start + offset
        renderer.draw(frame)
        const hits = canvasLayerGeometry(scene, frame, { hasImage: () => false })
        return { frame, bounds: Object.fromEntries(hits.map(hit => [hit.id, hit.bounds])) }
      })
      return { id: group.id, start: group.start, end: group.end, samples }
    })
    let data
    if (encode) {
      const file = await encodeOnCanvas(canvas, { document: scene, images: {}, signal })
      data = await new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result.split(',')[1])
        reader.onerror = () => reject(reader.error)
        reader.readAsDataURL(file)
      })
    }
    return { scenes, data }
  } finally { renderer.dispose(); media.dispose() }
}
