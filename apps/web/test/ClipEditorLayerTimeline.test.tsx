// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { ClipEditor } from '@/components/ClipEditor'
import { makeReadyPayload } from './editorFixtures'
import { createComposition, makeLayer } from '../../../packages/hyperframes/src/layers'

vi.mock('@/components/hyperframes/LayerCanvas', () => ({ default: () => null }))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.sessionStorage.clear()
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

test('a prompt result inserts at its original playhead and opens editable properties', async () => {
  const payload = makeReadyPayload()
  const document = createComposition({ width: 1080, height: 1920, fps: 30, duration: 10 })
  document.layers = [{ ...makeLayer('text', 'prompt-layer', 15, 135), name: 'Judul baru', text: 'Isi judul' }]
  let finishScene!: (response: Response) => void
  const pending = new Promise<Response>(resolve => { finishScene = resolve })
  const fetchMock = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
    const url = String(input)
    if (url.endsWith('/layer-prompt')) return Response.json({ projectId: 'motion', revisionId: 'result', layerId: 'prompt-layer' })
    if (url.includes('/revisions/result/layers')) return pending
    if (options?.method === 'PATCH') return Response.json({ ok: true, editVersion: 1 })
    return Response.json(payload)
  })
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  render(<ClipEditor clipId={payload.clip.id} ownerId="owner" generationEnabled />)
  const timeline = within(await screen.findByRole('region', { name: 'Timeline editor' }))
  fireEvent.change(timeline.getByRole('slider', { name: 'Playhead' }), { target: { value: '12' } })
  fireEvent.click(timeline.getByText('Add layer'))
  fireEvent.change(timeline.getByLabelText('New layer prompt'), { target: { value: 'Buat judul krem' } })
  fireEvent.click(timeline.getByRole('button', { name: 'Generate layer' }))
  await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/revisions/result/layers'))).toBe(true))
  fireEvent.change(timeline.getByRole('slider', { name: 'Playhead' }), { target: { value: '18' } })
  await act(async () => { finishScene(Response.json({ document, pending: [] })); await pending })

  const result = await timeline.findByRole('button', { name: 'Judul baru, 4.0 detik' }, { timeout: 5000 })
  expect(result.parentElement?.style.left).toBe('432px')
  fireEvent.click(result)
  expect(await screen.findByLabelText('On-screen text')).toHaveValue('Isi judul')
  expect(screen.getByLabelText('Font')).toHaveValue('Inter')
  const x = screen.getByLabelText('X position (%)')
  fireEvent.change(x, { target: { value: '23' } })
  fireEvent.blur(x)
  await waitFor(() => {
    const saved = fetchMock.mock.calls.filter(([, options]) => options?.method === 'PATCH').at(-1)
    const timeline = JSON.parse(String(saved?.[1]?.body)).editSpec.timeline
    expect(Object.values(timeline.scenePlacements)).toContainEqual(expect.objectContaining({
      document: expect.objectContaining({ layers: [expect.objectContaining({ x: 0.23, text: 'Isi judul' })] }),
    }))
  }, { timeout: 5000 })
}, 15000)
