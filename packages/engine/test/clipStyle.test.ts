import { expect, test } from 'vitest'
import { applyTimelineCommand, createClipStyle, normalizeClipStyle, normalizeEditSpecV3, recommendClipStyle } from '../src'
import { context, primaryClip, primaryTrack, spec } from './timelineFixtures'

test.each([
  ['Cara membuat video', 'Ternyata mudah!', 'word-wipe'],
  ['Unexpected result', 'You need to see this!', 'word-highlight'],
  ['Percakapan di studio', 'Mulai dari pengalaman', 'editorial-emphasis'],
] as const)('recommends a presentation for %s', (title, hook, preset) => {
  expect(recommendClipStyle(title, hook)).toBe(preset)
})

test('keeps a framed, styled clip through a trim and JSON reload', () => {
  const style = {
    ...createClipStyle('word-highlight', 'Dengar ini'),
    frameId: 'device-phone' as const,
    deviceFit: 'cover' as const,
    film: true,
    speaker: { name: 'Rina', role: 'Host', start: 4, duration: 3 },
  }
  expect(style.hookDuration).toBe(3)
  const applied = applyTimelineCommand(spec, { type: 'setClipStyle', style }, context)
  const trimmed = applyTimelineCommand(applied, {
    type: 'trimClip',
    trackId: primaryTrack.id,
    clipId: primaryClip.id,
    edge: 'start',
    sourceTime: 4,
  }, context)
  const reloaded = normalizeEditSpecV3(JSON.parse(JSON.stringify(trimmed)), context)
  expect(reloaded.timeline.duration).toBe(26)
  expect(reloaded.clipStyle).toEqual(style)
  const reset = applyTimelineCommand(reloaded, { type: 'setClipStyle', style: null }, context)
  expect(reset.clipStyle).toBeUndefined()
  expect(reset.timeline).toEqual(reloaded.timeline)
})

test('opens older or malformed settings with the standard treatment', () => {
  expect(normalizeEditSpecV3(spec, context)).not.toHaveProperty('clipStyle')
  expect(normalizeClipStyle({ version: 2, frameId: 'device-phone' })).toBeUndefined()
  expect(normalizeClipStyle({ version: 1, frameId: 'javascript:foo', hook: {} })).toBeUndefined()
  expect(normalizeClipStyle({ version: 1, frameId: 'camcorder', speaker: { name: ' Rina ', start: -3 } }))
    .toMatchObject({ frameId: 'camcorder', speaker: { name: 'Rina', start: 0, duration: 3 } })
})

test('claims only edits that actually change the style', () => {
  const style = createClipStyle(null, '')
  expect(applyTimelineCommand(spec, { type: 'setClipStyle', style }, context)).toBe(spec)
  const framed = { ...style, frameId: 'sketched' as const }
  const applied = applyTimelineCommand(spec, { type: 'setClipStyle', style: framed }, context)
  expect(applyTimelineCommand(applied, { type: 'setClipStyle', style: framed }, context)).toBe(applied)
  expect(normalizeEditSpecV3(applied, { ...context, allowClipStyle: false }).clipStyle).toBeUndefined()
})
