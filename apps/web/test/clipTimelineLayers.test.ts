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

test('Caption News uses the clip footage beneath the headline', () => {
  const command = createClipLayerCommand(makeEditorSpec(), 6, { kind: 'style', id: 'caption-news', presentation: 'separate' }, 'news')
  expect(command.type).toBe('insertScenePlacement')
  if (command.type !== 'insertScenePlacement') return
  const kinds = command.placement.document.layers.map(layer => layer.kind)
  expect(kinds).toContain('text')
  expect(kinds).not.toContain('background')
  expect(kinds).not.toContain('image')
})
