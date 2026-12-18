import { expect, test } from 'vitest'
import { createComposition, makeLayer } from '../../../packages/hyperframes/src/layers'
import { insertLayerModule } from '../../../packages/hyperframes/src/layer-modules'
import { layerDelta } from '../components/hyperframes/layerEditorClient'
import { rebaseLayerDraft } from '../components/hyperframes/layerDraftRecovery'

const scene = createComposition({ width: 1080, height: 1920, fps: 30, duration: 10 })
const title = makeLayer('text', 'title', 0, 150)
const base = { ...scene, layers: [title] }

test('a recovered text edit keeps a remote trim and a later generated layer', () => {
  const edited = { ...scene, layers: [{ ...title, text: 'My edit' }] }
  const generated = makeLayer('shape', 'new', 150, 300)
  const remote = { ...scene, layers: [{ ...title, end: 90 }, generated] }
  const result = rebaseLayerDraft({ base, baseVersion: 0, delta: layerDelta(base, edited) }, remote, 1)
  expect(result.conflicts).toEqual([])
  expect(result.document.layers).toEqual([{ ...title, text: 'My edit', end: 90 }, generated])
})

test('a lost response can acknowledge an older edit without dropping a later draft edit', () => {
  const first = { ...scene, layers: [{ ...title, text: 'First' }] }
  const latest = { ...scene, layers: [{ ...title, text: 'Second' }] }
  const generated = makeLayer('shape', 'new', 150, 300)
  const saved = { ...first, layers: [...first.layers, generated] }
  const result = rebaseLayerDraft({
    base, baseVersion: 0, delta: layerDelta(base, latest),
    submitted: { version: 0, document: first, delta: layerDelta(base, first) },
  }, saved, 1)
  expect(result.conflicts).toEqual([])
  expect(result.document.layers).toEqual([{ ...title, text: 'Second' }, generated])
})

test('overlapping fields stay available for review while disjoint fields survive either choice', () => {
  const edited = { ...scene, layers: [{ ...title, text: 'Mine', end: 90 }] }
  const remote = { ...scene, layers: [{ ...title, text: 'Other tab' }] }
  const draft = { base, baseVersion: 0, delta: layerDelta(base, edited) }
  const result = rebaseLayerDraft(draft, remote, 1)
  expect(result.conflicts[0]).toMatchObject({ current: 'Other tab', proposed: 'Mine' })
  expect(result.document.layers[0]).toMatchObject({ text: 'Other tab', end: 90 })
  const review = rebaseLayerDraft(draft, remote, 1, new Set([result.conflicts[0]!.key]))
  expect(review.document.layers[0]).toMatchObject({ text: 'Mine', end: 90 })
})

test('rejecting a recovered group removal keeps edited and newly generated group members', () => {
  const base = insertLayerModule(scene, 'takeaway', 'close', 0, 'grouped')
  const revised = { ...base, layers: [
    { ...base.layers[0]!, name: 'Remotely changed' }, ...base.layers.slice(1),
    { ...makeLayer('shape', 'late-member', 10, 60), groupId: 'close-style' },
  ] }
  const draft = { base, baseVersion: 1, delta: layerDelta(base, scene) }
  const result = rebaseLayerDraft(draft, revised, 2)
  expect(result.document).toEqual(revised)
  expect(result.conflicts).toHaveLength(1)
  expect(rebaseLayerDraft(draft, revised, 2, new Set([result.conflicts[0]!.key])).document).toEqual(scene)
})

test('recovers scene transitions by their pair and leaves a concurrent change available for review', () => {
  const groups = ['first', 'second', 'third'].map((id, index) => ({
    id, name: id, styleId: 'auto', scene: true as const, presentation: 'grouped' as const,
    x: 0, y: 0, scale: 1, opacity: 1, hidden: false, start: index * 80, end: (index + 1) * 80,
  }))
  const cut = { fromGroupId: 'first', toGroupId: 'second', style: 'wipe' as const, durationFrames: 8 }
  const other = { ...cut, fromGroupId: 'second', toGroupId: 'third' }
  const base = { ...scene, groups, sceneTransitions: [cut] }
  const local = { ...base, sceneTransitions: [{ ...cut, durationFrames: 10 }] }
  const remote = { ...base, sceneTransitions: [{ ...cut, durationFrames: 12 }, other] }
  const draft = { base, baseVersion: 1, delta: layerDelta(base, local) }
  const result = rebaseLayerDraft(draft, remote, 2)
  expect(result.document).toEqual(remote)
  expect(result.conflicts.map(conflict => conflict.key)).toEqual(['transition:first:second'])
  const chosen = rebaseLayerDraft(draft, remote, 2, new Set(['transition:first:second']))
  expect(chosen.document.sceneTransitions).toEqual([...local.sceneTransitions, other])
})
