import { expect, test } from 'vitest'
import { createClipStyle } from '@klipmatic/engine'
import { createClipStyleMotion, clipStyleMotionKey, type ClipMotionTimeline } from '@/lib/clipStyle/motion'
import { makeEditorSpec } from './editorFixtures'

test('resamples graphic cues from edited time after a backward seek, including cuts with no transcript', () => {
  const edit = makeEditorSpec(12)
  const style = { ...createClipStyle(null, ''), lookId: 'film-strip' as const }
  const timeline: ClipMotionTimeline = {
    to: () => timeline, fromTo: () => timeline, seek: () => timeline, time: () => 0, kill: () => {},
  }
  const factory = { timeline: () => timeline }
  const primary = edit.timeline.tracks.find(track => track.id === edit.timeline.primaryTrackId)!
  const first = primary.clips[0]!
  const initialKey = clipStyleMotionKey(style, edit, [])
  primary.clips = [{ ...first, sourceOut: 3 }, { ...first, id: 'second', timelineStart: 3, sourceIn: 3 }]
  expect(clipStyleMotionKey(style, edit, [])).not.toBe(initialKey)
  const motion = createClipStyleMotion(factory, style, edit, [])
  const firstBeat = motion.readFrame(.2).beat
  expect(firstBeat?.index).toBe(0)
  expect(motion.readFrame(3.25).beat).toMatchObject({ index: 1, elapsed: .25 })
  expect(motion.readFrame(.2).beat).toEqual(firstBeat)
  expect(createClipStyleMotion(factory, { ...style, lookMotion: false }, edit, []).readFrame(4).beat).toBeUndefined()
})
