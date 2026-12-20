// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { UrlForm } from '@/components/UrlForm'

const push = vi.fn()
const url = 'https://youtu.be/dQw4w9WgXcQ'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push }),
}))

beforeEach(() => {
  push.mockReset()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

test('pastes a share message and submits only the video link', async () => {
  const fetchMock = vi.fn().mockResolvedValue(Response.json({ projectId: 'project-1', jobId: 'job-1' }))
  vi.stubGlobal('fetch', fetchMock)
  render(<UrlForm />)
  const input = screen.getByLabelText('Link video')
  fireEvent.paste(input, { clipboardData: { getData: () => 'Tonton ini!\nhttps://vt.tiktok.com/ZSabcXY/ 🎥' } })
  expect(input).toHaveValue('https://vt.tiktok.com/ZSabcXY/')
  fireEvent.click(screen.getByRole('button', { name: 'Cari klip terbaik' }))
  await waitFor(() => expect(push).toHaveBeenCalledOnce())
  expect(JSON.parse(fetchMock.mock.calls[0]![1].body).url).toBe('https://vt.tiktok.com/ZSabcXY/')
})

test('keeps multiple pasted links separate for validation', () => {
  render(<UrlForm />)
  const input = screen.getByLabelText('Link video')
  const first = 'https://vt.tiktok.com/ZSabcXY/?tracking=1'
  fireEvent.paste(input, { clipboardData: { getData: () => first + '\n' + url } })
  expect(input).toHaveValue(first + ' ' + url)
})

test('submits the source URL and opens the created project', async () => {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ projectId: 'project-1', jobId: 'job-1' }),
  })
  vi.stubGlobal('fetch', fetchMock)
  render(<UrlForm />)
  fireEvent.change(screen.getByLabelText('Link video'), { target: { value: url } })
  expect(screen.getByRole('button', { name: 'Cari klip terbaik' })).toHaveClass('motion-cta')
  expect(screen.getByRole('button', { name: 'Cari klip terbaik' }).querySelector('svg')).toHaveClass(
    'motion-cta-arrow',
  )
  fireEvent.click(screen.getByRole('button', { name: 'Cari klip terbaik' }))

  expect(fetchMock).toHaveBeenCalledWith(
    '/api/projects',
    expect.objectContaining({
      method: 'POST',
    }),
  )
  expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({
    url,
    requestKey: expect.stringMatching(/^[0-9a-f-]{36}$/i),
  })
  await waitFor(() => {
    expect(push).toHaveBeenCalledWith('/projects/project-1?job=job-1')
  })
})

test('keeps the form usable and retries with the same key after losing the response', async () => {
  const fetchMock = vi.fn()
    .mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockResolvedValueOnce(new Response('Bad gateway', { status: 502 }))
    .mockResolvedValueOnce(Response.json({ projectId: 'original-project', jobId: 'original-job' }, { status: 201 }))
  vi.stubGlobal('fetch', fetchMock)
  render(<UrlForm />)
  const input = screen.getByLabelText('Link video')
  fireEvent.change(input, { target: { value: url } })
  fireEvent.click(screen.getByRole('button', { name: 'Cari klip terbaik' }))

  expect(await screen.findByRole('alert')).toHaveTextContent('Pengiriman belum dapat dikonfirmasi.')
  expect(input).toHaveValue(url)
  expect(input).toBeEnabled()
  fireEvent.click(screen.getByRole('button', { name: 'Coba lagi' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Coba lagi' }))

  await waitFor(() => expect(push).toHaveBeenCalledOnce())
  expect(push).toHaveBeenCalledWith('/projects/original-project?job=original-job')
  const submitted = fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body))
  expect(submitted).toHaveLength(3)
  expect(submitted[1]).toEqual(submitted[0])
  expect(submitted[2]).toEqual(submitted[0])
})

test('uses a new request key for an intentional second analysis of the same URL', async () => {
  const fetchMock = vi.fn()
    .mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockResolvedValueOnce(Response.json({ projectId: 'new-project', jobId: 'new-job' }, { status: 201 }))
  vi.stubGlobal('fetch', fetchMock)
  render(<UrlForm />)
  fireEvent.change(screen.getByLabelText('Link video'), { target: { value: url } })
  fireEvent.click(screen.getByRole('button', { name: 'Cari klip terbaik' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Mulai analisis baru' }))

  await waitFor(() => expect(push).toHaveBeenCalledWith('/projects/new-project?job=new-job'))
  const [initial, next] = fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body))
  expect(next.url).toBe(initial.url)
  expect(next.requestKey).not.toBe(initial.requestKey)
})
