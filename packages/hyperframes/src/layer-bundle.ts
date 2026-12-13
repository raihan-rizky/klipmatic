import { validateBundle } from './bundle'
import type { BundleAsset, SourceBundle } from './contracts'
import { parseComposition, type Composition } from './layers'
import { mountComposition } from './layer-runtime'

export function compileLayerBundle(input: Composition, assets: BundleAsset[], imagePaths: Record<string, string>): SourceBundle {
  const scene = parseComposition(input)
  const { width, height, duration } = scene.output
  const allowed = new Set(assets.map(asset => asset.path))
  const images = Object.fromEntries(Object.entries(imagePaths).filter(([, path]) => allowed.has(path)))
  for (const layer of scene.layers) {
    if (layer.kind === 'image' && layer.assetId && !Object.hasOwn(images, layer.assetId)) throw new Error('Gambar lapisan belum tersedia.')
  }
  const index = '<!doctype html><html><head><meta charset="utf-8">' +
    '<style>html,body{margin:0;padding:0;overflow:hidden;background:#121310}</style></head><body>' +
    '<main id="scene" data-composition-id="layered" data-start="0" data-width="' + width +
    '" data-height="' + height + '" data-duration="' + duration + '"></main>' +
    '<script src="scripts/scene.js"></script></body></html>'
  const script = [
    'const mount = (' + mountComposition.toString() + ');',
    'const scene = ' + JSON.stringify(scene) + ';',
    'const images = ' + JSON.stringify(images) + ';',
    'const player = mount(document.getElementById("scene"), scene, images);',
    'const clock = { frame: 0 };',
    'const timeline = gsap.timeline({ paused: true });',
    'timeline.to(clock, {frame: scene.output.duration * scene.output.fps, duration: scene.output.duration, ease: "none", onUpdate: () => player.seek(Math.round(clock.frame))});',
    'window.__timelines = window.__timelines || {};',
    'window.__timelines.layered = timeline;',
  ].join('\n')
  return validateBundle({ version: 1, output: scene.output, files: { 'index.html': index, 'scripts/scene.js': script }, assets })
}
