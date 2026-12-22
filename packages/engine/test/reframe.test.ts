import { expect, test } from 'vitest'
import {
  applyTimelineCommand, mapOutputTime, normalizeEditSpecV3, normalizeReframePath,
  sampleReframePath, visualLayerGeometry, type ReframePath,
} from '../src'
import { context, primaryClip, primaryTrack, spec } from './timelineFixtures'

const path: ReframePath = {
  version: 1,
  durationSec: 30,
  keyframes: [
    { timeSec: 0, x: 0.2 },
    { timeSec: 10, x: 0.4 },
    { timeSec: 20, x: 0.9, cut: true },
    { timeSec: 25, x: 0.6 },
  ],
}

test('reframe interpolates between observations and jumps on the first frame of a new shot', () => {
  expect(sampleReframePath(path, 5)).toBeCloseTo(0.3)
  expect(sampleReframePath(path, 19.999)).toBe(0.4)
  expect(sampleReframePath(path, 20)).toBe(0.9)
  expect(sampleReframePath(path, 30)).toBe(0.6)
})

test('normalization rejects a whole path if its timeline or coordinates are invalid', () => {
  expect(normalizeReframePath(path)).toEqual(path)
  for (const keyframes of [
    [],
    [{ timeSec: 0, x: NaN }],
    [{ timeSec: 0, x: 1.1 }],
    [{ timeSec: 31, x: 0.3 }],
    [{ timeSec: 1, x: 0.2 }, { timeSec: 0, x: 0.7 }],
    [{ timeSec: 0, x: 0.2 }, { timeSec: 0, x: 0.7, cut: true }],
    [{ timeSec: 0, x: 0.2, cut: 'true' }],
    Array.from({ length: 241 }, (_, index) => ({ timeSec: index / 10, x: 0.5 })),
  ]) {
    expect(normalizeReframePath({ ...path, keyframes })).toBeUndefined()
  }
  expect(normalizeReframePath({ ...path, durationSec: Infinity })).toBeUndefined()
  expect(normalizeEditSpecV3({ ...spec, reframe: { assetId: 'asset-image', path } }, context).reframe)
    .toBeUndefined()
})

test('compositor uses mapped source time through trim, split and move and restores manual crop on removal', () => {
  const manual = { ...spec, crop: { ...spec.crop, focusX: 0.1, zoom: 1.3 } }
  const automatic = applyTimelineCommand(manual, {
    type: 'setReframe', reframe: { path, assetId: context.candidateAssetId },
  }, context)
  const trimmed = applyTimelineCommand(automatic, {
    type: 'trimClip', trackId: primaryTrack.id, clipId: primaryClip.id, edge: 'start', sourceTime: 10,
  }, context)
  const split = applyTimelineCommand(trimmed, {
    type: 'splitClip', trackId: primaryTrack.id, clipId: primaryClip.id, outputTime: 10,
  }, context)
  const right = split.timeline.tracks.find(track => track.id === primaryTrack.id)!.clips[1]!
  const moved = applyTimelineCommand(split, {
    type: 'moveClip', trackId: primaryTrack.id, clipId: right.id, timelineStart: 12,
  }, context)

  expect(normalizeEditSpecV3(JSON.parse(JSON.stringify(moved)), context).reframe)
    .toEqual(automatic.reframe)
  const layer = mapOutputTime(moved, 12, context).find(item => item.clipId === right.id)!
  expect(layer.sourceTime).toBe(20)
  const geometry = visualLayerGeometry(moved, { ...layer, primary: true }, 1920, 1080)
  expect(geometry.crop.sx + geometry.crop.sw).toBe(1920)

  const restored = applyTimelineCommand(moved, { type: 'setReframe' }, context)
  expect(restored.reframe).toBeUndefined()
  expect(restored.crop).toEqual(manual.crop)
  expect(visualLayerGeometry(moved, { ...layer, primary: true, assetId: 'asset-video' }, 1920, 1080))
    .toEqual(visualLayerGeometry(restored, { ...layer, primary: true }, 1920, 1080))
})
