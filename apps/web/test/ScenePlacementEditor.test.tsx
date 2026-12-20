// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { SceneSourcePicker } from '../components/editor/SceneSourcePicker'
import { DEFAULT_OUTPUT } from '../../../packages/hyperframes/src/contracts'
import { createComposition } from '../../../packages/hyperframes/src/layers'
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})
test('inserts a named generated scene into a footage clip and retries with the same insertion key', async () => {
  const pin = {
    sourceId: 'pin',
    inFrame: 30,
    outFrame: 60,
    document: createComposition(DEFAULT_OUTPUT),
    images: {},
  }
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        sources: [{ id: 'rev', kind: 'revision', title: 'Opener', groups: [{ id: 'g', name: 'Intro' }] }],
      }),
    )
    .mockResolvedValueOnce(Response.json({ error: { message: 'Image unavailable' } }, { status: 503 }))
    .mockResolvedValueOnce(Response.json(pin))
  vi.stubGlobal('fetch', fetcher)
  const insert = vi.fn()
  render(<SceneSourcePicker clipId="footage" disabled={false} onInsert={insert} />)
  fireEvent.click(screen.getByRole('button', { name: 'Add generated scene' }))
  const select = await screen.findByLabelText('Generated scene')
  fireEvent.change(select, { target: { value: '1' } })
  fireEvent.click(screen.getByRole('button', { name: 'Insert at playhead' }))
  await screen.findByText('Image unavailable')
  fireEvent.click(screen.getByRole('button', { name: 'Insert at playhead' }))
  await waitFor(() => expect(insert).toHaveBeenCalledWith(pin, 'Opener / Intro'))
  expect(fetcher.mock.calls[1]![1].body).toEqual(fetcher.mock.calls[2]![1].body)
})
