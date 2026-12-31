// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { applyTimelineCommand, mapWordsToTimeline, normalizeEditSpecV3 } from '@klipmatic/engine'
import { ClipAnalysisPanel } from '@/components/editor/ClipAnalysisPanel'
import { editorContext, makeEditorSpec } from './editorFixtures'

afterEach(cleanup)

test('a manual phrase correction follows its source after trimming, saving and reloading', () => {
  const spec = makeEditorSpec()
  const caption = spec.timeline.tracks.find(track => track.type === 'caption')!.clips[0]!
  Object.assign(caption, { sourceIn: 5, sourceOut: 12, timelineStart: 2 })
  const words = ['Skip', 'Coba', 'tes', 'dulu'].map((text, i) => ({
    text, start: [0, 6, 6.5, 7][i]!, end: [0.4, 6.4, 6.9, 7.4][i]!,
  }))
  const save = vi.fn()
  render(<ClipAnalysisPanel analysis={{ startSec: 0, endSec: 30, score: 1, hook: '', reason: null }}
    spec={spec} words={words} playhead={3} onSeek={vi.fn()} onEdit={save} />)
  fireEvent.click(screen.getByRole('button', { name: 'Edit transkrip 0:03' }))
  fireEvent.change(screen.getByRole('textbox', { name: 'Transkrip 0:03' }), { target: { value: 'Coba mikrofon baru dulu' } })
  fireEvent.click(screen.getByRole('button', { name: 'Simpan' }))
  const next = applyTimelineCommand(spec, { type: 'updateCaptions', captions: { transcript: save.mock.calls[0]![0] } }, editorContext)
  const saved = normalizeEditSpecV3(JSON.parse(JSON.stringify(next)), editorContext)
  expect(saved.captions.transcript?.[0]).toEqual(words[0])
  expect(mapWordsToTimeline(words, saved)).toEqual([
    { text: 'Coba', start: 3, end: expect.closeTo(3.4) },
    { text: 'mikrofon', start: 3.5, end: expect.closeTo(3.7) },
    { text: 'baru', start: expect.closeTo(3.7), end: expect.closeTo(3.9) },
    { text: 'dulu', start: 4, end: expect.closeTo(4.4) },
  ])
})
