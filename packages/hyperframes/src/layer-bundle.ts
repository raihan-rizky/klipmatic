import { validateBundle } from './bundle'
import type { BundleAsset, SourceBundle } from './contracts'
import { parseComposition, type Composition } from './layers'
import { mountComposition } from './layer-runtime'
import { paintParticles } from './layer-particles'
import { layerArtRenderer } from './layer-art-render'
import { sampleSceneCamera } from './scene-camera'
import { findSceneCuts, sampleSceneTransition } from './scene-transitions'
import { layoutGeneratedText, paintGeneratedText } from './generated-text'
import { actionCameras } from './action-scene/cameras'
import { actionCreatures } from './action-scene/creatures'
import { actionCutout } from './action-scene/cutout'
import { actionDiagram } from './action-scene/diagram'
import { actionPainter } from './action-scene/main'
import { motionLayout } from './action-scene/motion-layout'
import { motionPainter } from './action-scene/motion-painter'
import { actionProps } from './action-scene/props'
import { actionState } from './action-scene/state'
import { actionWorld } from './action-scene/world'
import { drawFlatFigure } from './reference-art/flat-figure'
import { modelGeometry } from './reference-art/geometry'
import { modelWorld } from './reference-art/model-world'
import { paintingStudio } from './reference-art/painting'
import { referencePainter } from './reference-art/painter'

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
  const hasMotion = scene.layers.some(layer => layer.kind === 'motion')
  const figures = scene.layers.some(layer => layer.kind === 'shape' && layer.figure)
  const models = scene.layers.some(layer => layer.kind === 'shape' && layer.model)
  const paintings = scene.layers.some(layer => layer.kind === 'shape' && layer.painting)
  const illustration = figures || models || paintings ? '(' + referencePainter.toString() + ')(' +
    (figures ? drawFlatFigure.toString() : 'undefined') + ',' + (models ? modelGeometry.toString() : 'undefined') +
    ',' + (models ? modelWorld.toString() : 'undefined') + ',' + (paintings ? paintingStudio.toString() : 'undefined') + ')' : 'undefined'
  const hasArtwork = scene.layers.some(layer => layer.keyframes || (layer.kind === 'shape' && (layer.drawing || layer.link)))
  const actionScript = hasMotion || scene.layers.some(layer => layer.kind === 'action') ? [
    'const world = (' + actionWorld.toString() + ')();',
    'const state = (' + actionState.toString() + ')();',
    'const creatures = (' + actionCreatures.toString() + ')(world, state);',
    'const props = (' + actionProps.toString() + ')(world);',
    'const diagram = (' + actionDiagram.toString() + ')(world);',
    'const cutout = (' + actionCutout.toString() + ')(world);',
    'const drawAction = (' + actionPainter.toString() + ')(world, state, (' + actionCameras.toString() + ')(), creatures, props, diagram, cutout);',
  ] : ['const drawAction = undefined;']
  const motionScript = hasMotion ? [
    'const planMotion = (' + motionLayout.toString() + ')(state, props);',
    'const drawMotion = (' + motionPainter.toString() + ')(world, creatures, props, diagram, cutout);',
  ] : ['const planMotion = undefined, drawMotion = undefined;']
  const script = [
    'const mount = (' + mountComposition.toString() + ');',
    'const scene = ' + JSON.stringify(scene) + ';',
    'const images = ' + JSON.stringify(images) + ';',
    ...actionScript,
    ...motionScript,
    'const art = ' + (hasArtwork ? '(' + layerArtRenderer.toString() + ')()' : 'undefined') + ';',
    'const visuals = { illustration: ' + illustration + ', cuts: ' + JSON.stringify(findSceneCuts(scene)) + ', sampleCut: (' + sampleSceneTransition.toString() +
      '), layoutText: (' + layoutGeneratedText.toString() + '), paintText: (' + paintGeneratedText.toString() +
      '), camera: (' + sampleSceneCamera.toString() + '), paintParticles: ' +
      (scene.layers.some(layer => layer.kind === 'effect' && layer.effect === 'particles') ? '(' + paintParticles.toString() + ')' : 'undefined') +
      ', drawAction, planMotion, drawMotion, art };',
    'const player = mount(document.getElementById("scene"), scene, images, visuals);',
    'const clock = { frame: 0 };',
    'const timeline = gsap.timeline({ paused: true });',
    'timeline.to(clock, {frame: scene.output.duration * scene.output.fps, duration: scene.output.duration, ease: "none", onUpdate: () => player.seek(Math.round(clock.frame))});',
    'window.__timelines = window.__timelines || {};',
    'window.__timelines.layered = timeline;',
  ].join('\n')
  return validateBundle({ version: 1, output: scene.output, files: { 'index.html': index, 'scripts/scene.js': script }, assets })
}
