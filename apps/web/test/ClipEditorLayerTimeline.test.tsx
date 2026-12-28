// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { ClipEditor } from '@/components/ClipEditor'
import { makeReadyPayload } from './editorFixtures'

vi.mock('@/components/hyperframes/LayerCanvas', () => ({ default: () => null }))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('clip editor adds manual layers and presets at the ruler playhead', async () => {
  const payload = makeReadyPayload()
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.endsWith('/segment')) return new Response(new Blob(['clip'], { type: 'video/mp4' }))
    if (url === '/api/clips/clip-1') return Response.json(payload)
    return Response.json({ assets: [] })
  }))
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL() { return 'blob:clip-1' }
    static revokeObjectURL() {}
  })
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)

  render(<ClipEditor clipId={payload.clip.id} />)
  const timeline = within(await screen.findByRole('region', { name: 'Timeline editor' }))
  fireEvent.change(timeline.getByRole('slider', { name: 'Playhead' }), { target: { value: '12' } })

  fireEvent.click(timeline.getByText('Add layer'))
  fireEvent.click(timeline.getByRole('button', { name: 'Add manually' }))
  const text = timeline.getByRole('button', { name: 'Text, 5.0 detik' })
  expect(text).toHaveAttribute('aria-pressed', 'true')
  expect(text.parentElement?.style.left).toBe('432px')

  fireEvent.click(timeline.getByRole('button', { name: 'Hapus' }))
  expect(timeline.queryByRole('button', { name: 'Text' })).toBeNull()
  fireEvent.click(timeline.getByRole('button', { name: 'Undo' }))
  expect(timeline.getByRole('button', { name: 'Text, 5.0 detik' })).toBeVisible()

  fireEvent.click(timeline.getByRole('button', { name: 'Layer styles' }))
  const library = within(await screen.findByRole('dialog', { name: 'Layer starters' }, { timeout: 5000 }))
  fireEvent.click(library.getByRole('button', { name: /Clean Bar Lower Third/ }))
  fireEvent.click(library.getByRole('button', { name: 'Add to timeline' }))
  const preset = timeline.getByRole('button', { name: 'Clean Bar Lower Third, 4.8 detik' })
  expect(preset.parentElement?.style.left).toBe('432px')
}, 15_000)
