import { expect, test } from 'vitest'
import { applyTimelineCommand, createDefaultEditSpecV3, type TimelineContext } from '../src'
import { createComposition, makeLayer } from '../../hyperframes/src/layers'
import { DEFAULT_OUTPUT } from '../../hyperframes/src/contracts'
const context: TimelineContext = {
  sourceId: 'footage',
  candidateAssetId: 'video',
  candidateDuration: 15,
  assets: {},
}
const document = { ...createComposition(DEFAULT_OUTPUT), layers: [makeLayer('text', 'title', 0, 150)] }
const initial = createDefaultEditSpecV3(context)
function insert(spec: typeof initial, id: string) {
  return applyTimelineCommand(
    spec,
    {
      type: 'insertScenePlacement',
      placementId: 'scene:' + id,
      placement: { sourceId: 'pin', document },
      inFrame: 30,
      outFrame: 150,
      trackId: 'visuals',
      trackName: 'Scenes',
      clipId: id,
      timelineStart: 4,
      linkedAudio: { trackId: 'sound', trackName: 'Scene sound', clipId: id + '-audio' },
    },
    context,
  )
}
test('two uses and both halves of a split have independent scene documents and linked audio source ranges', () => {
  const twice = insert(insert(initial, 'a'), 'b')
  const split = applyTimelineCommand(
    twice,
    { type: 'splitClip', trackId: 'visuals', clipId: 'a', outputTime: 5 },
    context,
  )
  const vids = split.timeline.tracks.find((t) => t.id === 'visuals')!.clips
  const audio = split.timeline.tracks.find((t) => t.id === 'sound')!.clips
  expect(vids.map((c) => [c.sourceIn, c.sourceOut])).toEqual([
    [1, 2],
    [2, 5],
    [1, 5],
  ])
  expect(audio.map((c) => c.assetId)).toEqual(vids.map((c) => c.assetId))
  expect(new Set(vids.map((c) => c.assetId)).size).toBe(3)
  const edited = applyTimelineCommand(
    split,
    { type: 'setPlacementScene', trackId: 'visuals', clipId: 'a', document: { ...document, layers: [] } },
    context,
  )
  expect(vids.map((c) => edited.timeline.scenePlacements![c.assetId]!.document.layers.length)).toEqual([0, 1, 1])
  expect(document.layers).toHaveLength(1)
  const locked = applyTimelineCommand(
    edited,
    { type: 'setTrackLocked', trackId: 'visuals', locked: true },
    context,
  )
  expect(
    applyTimelineCommand(
      locked,
      { type: 'setPlacementScene', trackId: 'visuals', clipId: 'a', document },
      context,
    ),
  ).toBe(locked)
})

test('duplicating a visual scene keeps its own linked cue track', () => {
  const placed = insert(initial, 'a')
  const copy = applyTimelineCommand(
    placed,
    { type: 'duplicateTrack', trackId: 'visuals', newTrackId: 'copy', clipIds: ['b'] },
    context,
  )
  const cloned = copy.timeline.tracks.find((t) => t.id === 'copy')!.clips[0]!
  expect(cloned.assetId).not.toBe('scene:a')
  expect(
    copy.timeline.tracks.find((t) => t.id === 'sound')!.clips.find((c) => c.linkGroupId === cloned.linkGroupId)
      ?.assetId,
  ).toBe(cloned.assetId)
})

test('converting a saved layer export keeps its trimmed cut, linked sound and transition', () => {
  const asset = { id: 'flat', mediaType: 'video' as const, duration: 5, width: 1080, height: 1920, hasAudio: true }
  const media = { ...context, assets: { flat: asset } }
  let cut = initial
  for (const [index, clipId] of ['opening', 'closing'].entries()) {
    cut = applyTimelineCommand(
      cut,
      {
        type: 'insertAsset',
        trackId: 'overlays',
        trackName: 'Overlays',
        clipId,
        assetId: 'flat',
        timelineStart: index * 7,
        initialTransform: { x: 0.2, y: 0.3, width: 0.5, height: 0.6 },
        linkedAudio: { trackId: 'sound', trackName: 'Sound', clipId: clipId + '-audio' },
      },
      media,
    )
  }
  cut = applyTimelineCommand(
    cut,
    { type: 'trimClip', trackId: 'overlays', clipId: 'opening', edge: 'start', sourceTime: 1 },
    media,
  )
  cut = applyTimelineCommand(
    cut,
    {
      type: 'addTransition',
      transition: {
        id: 'fade',
        type: 'fade',
        duration: 0.3,
        target: { kind: 'clip-edge', clipId: 'opening', edge: 'out' },
      },
    },
    media,
  )
  expect(cut.timeline.transitions).toHaveLength(1)
  const edited = applyTimelineCommand(
    cut,
    {
      type: 'setPlacementScene',
      trackId: 'overlays',
      clipId: 'opening',
      document,
      convert: { sourceId: 'pin', placementId: 'scene:opening' },
    },
    media,
  )
  expect(edited.timeline.transitions).toEqual(cut.timeline.transitions)
  expect(edited.timeline.tracks).toEqual(
    cut.timeline.tracks.map((track) => ({
      ...track,
      clips: track.clips.map((clip) =>
        clip.id === 'opening' || clip.id === 'opening-audio' ? { ...clip, assetId: 'scene:opening' } : clip,
      ),
    })),
  )
  expect(edited.timeline.scenePlacements?.['scene:opening']?.sourceId).toBe('pin')
  expect(cut.timeline.scenePlacements).toBeUndefined()
})
