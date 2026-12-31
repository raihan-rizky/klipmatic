import { applyTimelineCommand, normalizeEditSpecV3 } from '@klipmatic/engine'
import { expect, test } from 'vitest'
import { CLIP_LAYER_SOURCE, createClipLayerCommand } from '@/lib/clipTimelineLayers'
import { createEditorHistory, editorHistoryReducer } from '@/components/editor/editorHistory'
import { editorContext, makeEditorSpec } from './editorFixtures'

test('inserts an editable text layer at the playhead and undoes it as one change', () => {
  const spec = makeEditorSpec()
  const command = createClipLayerCommand(spec, 12, { kind: 'visual', layer: 'text' }, 'title')
  const next = applyTimelineCommand(spec, command, editorContext)

  expect(next.timeline.tracks.slice(0, 3)).toEqual(spec.timeline.tracks)
  expect(next.timeline.tracks.at(-1)).toMatchObject({
    name: 'Text', clips: [{ assetId: 'scene:title', timelineStart: 12, sourceIn: 0, sourceOut: 5,
      transform: { x: 0, y: 0, width: 1, height: 1 } }],
  })
  expect(next.timeline.scenePlacements?.['scene:title']).toMatchObject({
    sourceId: CLIP_LAYER_SOURCE, document: { layers: [{ kind: 'text' }] },
  })
  expect(normalizeEditSpecV3(JSON.parse(JSON.stringify(next)), editorContext)).toEqual(next)
  const history = editorHistoryReducer(createEditorHistory(spec), { type: 'push', spec: next })
  expect(editorHistoryReducer(history, { type: 'undo' }).present).toEqual(spec)
})

test('adds a grouped style within the remaining frames of a cut', () => {
  const spec = makeEditorSpec()
  const command = createClipLayerCommand(spec, 29.8, { kind: 'style', id: 'clean-bar', presentation: 'grouped' }, 'style')
  const next = applyTimelineCommand(spec, command, editorContext)

  const [clip] = next.timeline.tracks.at(-1)!.clips
  expect(clip!.timelineStart + clip!.sourceOut).toBeCloseTo(30)
  expect(next.timeline.scenePlacements?.['scene:style']?.document.groups[0]).toMatchObject({
    styleId: 'clean-bar', presentation: 'grouped',
  })
  expect(() => createClipLayerCommand(spec, 30, { kind: 'visual', layer: 'text' }, 'too-late')).toThrow()
})

test('keeps backgrounds behind footage by default and persists moves in both directions', () => {
  const source = makeEditorSpec()
  const primary = source.timeline.primaryTrackId
  const added = applyTimelineCommand(source,
    createClipLayerCommand(source, 0, { kind: 'visual', layer: 'background' }, 'backdrop'), editorContext)
  const backdrop = 'layer:backdrop'
  const visualOrder = (spec: typeof source) => spec.timeline.tracks.filter(track => track.type === 'video').map(track => track.id)
  expect(visualOrder(added)).toEqual([backdrop, primary])

  let history = createEditorHistory(added)
  for (const [from, to] of [[backdrop, primary], [primary, backdrop]] as const) {
    const previous = history.present
    const neighbor = previous.timeline.tracks.find(track => track.id === to)!
    const next = applyTimelineCommand(previous, { type: 'reorderTrack', trackId: from, order: neighbor.order }, editorContext)
    expect(visualOrder(next)).toEqual([to, from])
    expect(next.timeline.primaryTrackId).toBe(primary)
    expect(normalizeEditSpecV3(JSON.parse(JSON.stringify(next)), editorContext)).toEqual(next)
    history = editorHistoryReducer(history, { type: 'push', spec: next })
    expect(editorHistoryReducer(history, { type: 'undo' }).present).toEqual(previous)
  }
})

test('Caption News uses the clip footage beneath the headline', () => {
  const command = createClipLayerCommand(makeEditorSpec(), 6, { kind: 'style', id: 'caption-news', presentation: 'separate' }, 'news')
  expect(command.type).toBe('insertScenePlacement')
  if (command.type !== 'insertScenePlacement') return
  const kinds = command.placement.document.layers.map(layer => layer.kind)
  expect(kinds).toContain('text')
  expect(kinds).not.toContain('background')
  expect(kinds).not.toContain('image')
})

test.each(['studio-stack', 'neon-cut', 'film-strip'] as const)('adds the editable %s graphic with the current transcript', lookId => {
  const original = makeEditorSpec()
  const command = createClipLayerCommand(original, 29.6, { kind: 'look-graphic', lookId, text: 'Mulai dari mikrofon.' }, 'grafis')
  const updated = applyTimelineCommand(original, command, editorContext)
  const document = updated.timeline.scenePlacements!['scene:grafis']!.document
  expect(document.layers.filter(layer => layer.kind === 'text').map(layer => layer.text)).toEqual(['Mulai dari mikrofon.'])
  expect(document.layers.some(layer => layer.kind === 'effect')).toBe(true)
  expect(document.groups[0]?.presentation).toBe('grouped')
  const clip = updated.timeline.tracks.at(-1)!.clips[0]!
  expect(clip.timelineStart + clip.sourceOut - clip.sourceIn).toBeCloseTo(30)
  expect(normalizeEditSpecV3(JSON.parse(JSON.stringify(updated)), editorContext)).toEqual(updated)
})

test.each(['portrait', 'landscape'])('keeps the %s film label clear of both detail frames', orientation => {
  const spec = makeEditorSpec()
  if (orientation === 'landscape') spec.output = { ...spec.output, width: 1920, height: 1080 }
  const command = createClipLayerCommand(spec, 0, { kind: 'look-graphic', lookId: 'film-strip', text: 'Mulai di sini' }, 'film')
  if (command.type !== 'insertScenePlacement') throw new Error('Expected an editable scene')
  const card = command.placement.document.layers.find(layer => layer.id === 'film-card')!
  const text = command.placement.document.layers.find(layer => layer.kind === 'text')!
  if (orientation === 'portrait') expect(card.y).toBeGreaterThan(.704 + .185)
  else expect(card.x + card.width).toBeLessThan(.697)
  expect(card.y + card.height).toBeLessThanOrEqual(1)
  expect(text.y).toBeGreaterThan(card.y)
  expect(text.y + text.height).toBeLessThanOrEqual(card.y + card.height)
})
