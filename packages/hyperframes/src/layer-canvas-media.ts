import fontManifest from '../assets/fonts.json'
import { activeLayerImageIds } from './layer-canvas'
import type { LayerTimingOverride } from './layer-runtime'
import type { Composition } from './layers'

export interface LayerCanvasMedia {
  prepareFrame(frame: number, timing?: LayerTimingOverride, current?: Composition): Promise<void>
  image(assetId: string): CanvasImageSource | undefined
  dispose(): void
}

type LoadedImage = { source: CanvasImageSource; bytes: number; close(): void }
const decodedBudget = 128 * 1024 * 1024
const fonts = new Map<string, Promise<void>>()

export async function prepareCanvasFont(family: string, weight: number) {
  const key = `${family}:${weight}`
  const fontSet = (typeof document === 'undefined'
    ? (globalThis as unknown as { fonts: FontFaceSet }).fonts : document.fonts) as FontFaceSet & { add(font: FontFace): void }
  let pending = fonts.get(key)
  if (!pending) {
    const font = fontManifest.filter(face => face.family === family)
      .reduce<(typeof fontManifest)[number] | undefined>((best, face) =>
        !best || Math.abs(face.weight - weight) < Math.abs(best.weight - weight) ? face : best, undefined)
    if (!font || !fontSet || typeof FontFace === 'undefined') throw new Error('A project font is unavailable on this device.')
    pending = new FontFace(font.family, `url(/hyperframes-fonts/${font.path.slice(6)})`, { weight: String(font.weight) })
      .load().then(face => { fontSet.add(face) }).catch(error => { fonts.delete(key); throw error })
    fonts.set(key, pending)
  }
  return pending
}

async function decode(blob: Blob, scene: Composition, assetId: string, signal: AbortSignal): Promise<LoadedImage> {
  if (typeof createImageBitmap === 'function') {
    let bitmap = await createImageBitmap(blob)
    try {
      const bounds = scene.layers.flatMap(layer => {
        if (layer.kind !== 'image' || layer.assetId !== assetId) return []
        const group = scene.groups.find(item => item.id === layer.groupId)
        const scale = (group?.scale ?? 1) * 1.3
        const w = layer.width * scene.output.width * scale / bitmap.width
        const h = layer.height * scene.output.height * scale / bitmap.height
        return [layer.fit === 'cover' ? Math.max(w, h) : Math.min(w, h)]
      })
      const scale = Math.min(1, Math.max(...bounds))
      if (scale < 1) {
        const resized = await createImageBitmap(bitmap, {
          resizeWidth: Math.max(1, Math.ceil(bitmap.width * scale)),
          resizeHeight: Math.max(1, Math.ceil(bitmap.height * scale)), resizeQuality: 'high',
        })
        bitmap.close()
        bitmap = resized
      }
      signal.throwIfAborted()
      return { source: bitmap, bytes: bitmap.width * bitmap.height * 4, close: () => bitmap.close() }
    } catch (error) { bitmap.close(); throw error }
  }
  if (typeof Image === 'undefined') throw new Error('Image decoding is unavailable on this device.')
  const image = new Image()
  const url = URL.createObjectURL(blob)
  try { image.src = url; await image.decode(); signal.throwIfAborted() }
  catch (error) { image.removeAttribute('src'); throw error }
  finally { URL.revokeObjectURL(url) }
  return { source: image, bytes: image.naturalWidth * image.naturalHeight * 4, close: () => image.removeAttribute('src') }
}

export async function prepareLayerCanvasMedia(scene: Composition, urls: Readonly<Record<string, string>>, signal: AbortSignal): Promise<LayerCanvasMedia> {
  await Promise.all(scene.layers.flatMap(layer => layer.kind === 'text' ? [prepareCanvasFont(layer.font, layer.weight)] : []))
  signal.throwIfAborted()
  const cache = new Map<string, LoadedImage>()
  let bytes = 0
  let disposed = false
  const release = (id: string, entry: LoadedImage) => { entry.close(); bytes -= entry.bytes; cache.delete(id) }
  return {
    async prepareFrame(frame, timing, current = scene) {
      signal.throwIfAborted()
      if (disposed) throw new Error('The image session closed.')
      const active = new Set(activeLayerImageIds(current, frame, timing))
      for (const id of active) {
        if (cache.has(id)) continue
        const url = Object.hasOwn(urls, id) && urls[id]
        if (!url) throw new Error('A layer image is unavailable.')
        const response = await fetch(url, { signal })
        if (!response.ok) throw new Error('A layer image could not be loaded.')
        const entry = await decode(await response.blob(), current, id, signal)
        if (disposed || signal.aborted) { entry.close(); signal.throwIfAborted(); throw new Error('The image session closed.') }
        for (const [other, value] of cache) {
          if (bytes + entry.bytes <= decodedBudget) break
          if (!active.has(other)) release(other, value)
        }
        if (bytes + entry.bytes > decodedBudget) { entry.close(); throw new Error('This frame needs more image memory than the editor can use on this device.') }
        bytes += entry.bytes
        cache.set(id, entry)
      }
    },
    image: id => cache.get(id)?.source,
    dispose() { disposed = true; for (const [id, entry] of cache) release(id, entry) },
  }
}
