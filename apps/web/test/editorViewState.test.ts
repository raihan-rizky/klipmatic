import { describe, expect, test } from 'vitest'
import { editorViewState } from '@/components/editor/editorViewState'

describe('editorViewState', () => {
  test('shows a fatal load error before payload exists', () => {
    expect(editorViewState(null, null, 'Editor gagal dimuat.')).toBe('error')
  })

  test('keeps users informed while the worker prepares a segment', () => {
    expect(
      editorViewState(
        { segment: { status: 'pending', url: null } },
        {},
        null,
      ),
    ).toBe('preparing')
  })

  test('keeps preparing until the worker publishes a source URL', () => {
    expect(
      editorViewState(
        { segment: { status: 'ready', url: null } },
        {},
        null,
      ),
    ).toBe('preparing')
  })

  test('opens the workspace as soon as the segment URL is available', () => {
    expect(
      editorViewState(
        { segment: { status: 'ready', url: '/api/clips/clip-1/segment' } },
        {},
        null,
      ),
    ).toBe('ready')
  })
})
