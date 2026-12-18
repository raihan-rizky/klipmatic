import { validateBundle } from './bundle'
import type { BundleAsset, SourceBundle } from './contracts'
import { parseComposition, type Composition } from './layers'
import { mountComposition } from './layer-runtime'
import { findSceneCuts, sampleSceneTransition } from './scene-transitions'
import { layoutGeneratedText, paintGeneratedText } from './generated-text'
import { actionCameras } from './action-scene/cameras'
import { actionCreatures } from './action-scene/creatures'
import { actionPainter } from './action-scene/main'
import { actionProps } from './action-scene/props'
import { actionState } from './action-scene/state'
import { actionWorld } from './action-scene/world'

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
  const actionScript = scene.layers.some(layer => layer.kind === 'action') ? [
    'const world = (' + actionWorld.toString() + ')();',
    'const state = (' + actionState.toString() + ')();',
    'const drawAction = (' + actionPainter.toString() + ')(world, state, (' + actionCameras.toString() + ')(), (' +
      actionCreatures.toString() + ')(world, state), (' + actionProps.toString() + ')(world));',
  ] : ['const drawAction = undefined;']
  const script = [
    'const mount = (' + mountComposition.toString() + ');',
    'const scene = ' + JSON.stringify(scene) + ';',
    'const images = ' + JSON.stringify(images) + ';',
    ...actionScript,
    'const visuals = { cuts: ' + JSON.stringify(findSceneCuts(scene)) + ', sampleCut: (' + sampleSceneTransition.toString() +
      '), layoutText: (' + layoutGeneratedText.toString() + '), paintText: (' + paintGeneratedText.toString() + '), drawAction };',
    'const player = mount(document.getElementById("scene"), scene, images, visuals);',
    'const clock = { frame: 0 };',
    'const timeline = gsap.timeline({ paused: true });',
    'timeline.to(clock, {frame: scene.output.duration * scene.output.fps, duration: scene.output.duration, ease: "none", onUpdate: () => player.seek(Math.round(clock.frame))});',
    'window.__timelines = window.__timelines || {};',
    'window.__timelines.layered = timeline;',
  ].join('\n')
  return validateBundle({ version: 1, output: scene.output, files: { 'index.html': index, 'scripts/scene.js': script }, assets })
}
