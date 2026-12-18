// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { createComposition, makeLayer, type LayerGroup } from '../../../packages/hyperframes/src/layers'
import { DEFAULT_OUTPUT } from '../../../packages/hyperframes/src/contracts'
import { findSceneCuts } from '../../../packages/hyperframes/src/scene-transitions'
import { SceneStrip } from '../components/hyperframes/SceneStrip'
import { SceneCutControls } from '../components/hyperframes/SceneCutControls'
import { applyLayerDelta, hasLayerDelta, layerDelta } from '../components/hyperframes/layerEditorClient'

function twoScenes() {
  const make = (id: string, name: string, start: number, end: number): LayerGroup =>
    ({ id, name, start, end, scene: true, styleId: 'auto', presentation: 'grouped', x: 0, y: 0, scale: 1, opacity: 1, hidden: false })
  const groups = [make('intro', 'Opening', 0, 90), make('step', 'First step', 90, 450)]
  const layers = groups.map(group => ({ ...makeLayer('text', `${group.id}-title`, group.start, group.end), groupId: group.id }))
  return { ...createComposition(DEFAULT_OUTPUT), groups, layers }
}

test('shows both scenes at the cut and identifies a scene with text that needs review', () => {
  const scene = twoScenes()
  const selectScene = vi.fn()
  const selectCut = vi.fn()
  render(<SceneStrip scene={scene} cuts={findSceneCuts(scene)} frame={0} selectedCut={null}
    reviewIds={['step-title']} onSelectScene={selectScene} onSelectCut={selectCut} />)
  fireEvent.click(screen.getByRole('button', { name: 'First step, text needs review' }))
  expect(selectScene).toHaveBeenCalledWith(scene.groups[1])
  fireEvent.click(screen.getByRole('button', { name: 'Opening to First step, Cut' }))
  expect(selectCut.mock.calls[0]?.[0]).toMatchObject({ frame: 90 })
})

test('previews a draft setting and saves only when applied', () => {
  const scene = twoScenes()
  const cut = findSceneCuts(scene)[0]!
  const button = document.createElement('button')
  const preview = vi.fn(), apply = vi.fn(), close = vi.fn()
  render(<SceneCutControls cut={cut} anchor={button} onPreview={preview} onApply={apply} onClose={close} />)
  fireEvent.click(screen.getByRole('button', { name: 'Wipe' }))
  fireEvent.click(screen.getByRole('button', { name: 'Preview cut' }))
  expect(preview).toHaveBeenCalledWith({ fromGroupId: 'intro', toGroupId: 'step', style: 'wipe', durationFrames: 9 })
  expect(apply).not.toHaveBeenCalled()
  expect(scene).not.toHaveProperty('sceneTransitions')
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
  expect(apply).toHaveBeenCalledWith(preview.mock.calls[0]![0])
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(close).toHaveBeenCalledOnce()
})

test('a cut edit and its undo keep independently generated groups', () => {
  const scene = twoScenes()
  const third = { ...scene.groups[1]!, id: 'third', name: 'Third', start: 400 }
  const authored = { ...scene, sceneTransitions: [{ fromGroupId: 'intro', toGroupId: 'step', style: 'wipe' as const, durationFrames: 9 }] }
  const other = { ...scene, groups: [...scene.groups, third],
    sceneTransitions: [{ fromGroupId: 'step', toGroupId: 'third', style: 'fade-through-color' as const, durationFrames: 6 }] }
  const delta = layerDelta(scene, authored)
  expect(hasLayerDelta(delta)).toBe(true)
  const applied = applyLayerDelta(other, delta)
  expect(applied.sceneTransitions).toEqual([...other.sceneTransitions, ...authored.sceneTransitions])
  expect(applyLayerDelta(applied, layerDelta(authored, scene)).sceneTransitions).toEqual(other.sceneTransitions)
})

test('a pending group edit preserves groups published by generation', () => {
  const scene = twoScenes()
  const baseline = { ...scene, groups: scene.groups.slice(0, 1), layers: scene.layers.slice(0, 1) }
  const edited = { ...baseline, groups: [{ ...baseline.groups[0]!, name: 'My opening' }] }
  const fresh = { ...scene, sceneTransitions: [{ fromGroupId: 'intro', toGroupId: 'step', style: 'fade-through-color' as const, durationFrames: 9 }] }
  const merged = applyLayerDelta(fresh, layerDelta(baseline, edited))
  expect(merged.groups.map(group => group.name)).toEqual(['My opening', 'First step'])
  expect(merged.layers).toEqual(fresh.layers)
  expect(merged.sceneTransitions).toEqual(fresh.sceneTransitions)
})
