// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { HyperframeWorkspace } from '../components/hyperframes/HyperframeWorkspace'
import { DEFAULT_DRAFT, type HyperframeProjectDto } from '../lib/hyperframes/types'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
afterEach(() => { cleanup(); vi.unstubAllGlobals(); sessionStorage.clear() })

test('preserves the prompt when applying a starter and gates draft downloads', () => {
  render(<HyperframeWorkspace generationEnabled />)
  fireEvent.change(screen.getByLabelText('Ide video'), { target: { value: 'Buat video Kopi Pagi' } })
  fireEvent.click(screen.getByRole('button', { name: 'Buka galeri gaya' }))
  fireEvent.change(screen.getByLabelText('Cari gaya'), { target: { value: 'Cobalt' } })
  fireEvent.click(screen.getByRole('button', { name: 'Pilih Cobalt Grid' }))
  fireEvent.click(screen.getByRole('button', { name: 'Gunakan Cobalt Grid' }))
  expect((screen.getByLabelText('Ide video') as HTMLTextAreaElement).value).toBe('Buat video Kopi Pagi')
  expect((screen.getByRole('button', { name: 'Unduh MP4 asli' }) as HTMLButtonElement).disabled).toBe(true)
  expect(screen.getByText('Contoh gaya, belum dirender')).toBeTruthy()
})

test('validates the prompt before creating a project', async () => {
  const fetcher = vi.fn()
  vi.stubGlobal('fetch', fetcher)
  render(<HyperframeWorkspace generationEnabled />)
  fireEvent.submit(screen.getByRole('form', { name: 'Buat animasi' }))
  expect(await screen.findByText('Tulis ide videomu terlebih dahulu.')).toBeTruthy()
  expect(fetcher).not.toHaveBeenCalled()
})

test('restores earlier ready revisions while a newer generation has failed', async () => {
  const first = { id: 'v1', number: 1, input: { ...DEFAULT_DRAFT, prompt: 'Kopi Pagi', starterId: 'blockframe' }, starterVersion: '0.10.35', sourceStatus: 'ready' as const, renderStatus: 'ready' as const, posterUrl: '/poster', videoUrl: '/video', downloadUrl: '/download', clipId: 'saved-clip', clipKind: 'generated' as const, error: null, createdAt: '2026-12-12T00:00:00Z' }
  const project: HyperframeProjectDto = { id: 'project', title: 'Kopi Pagi', draft: first.input, draftVersion: 1, activeRevisionId: null, selectedRevisionId: 'v2', revisions: [{ ...first, id: 'v2', number: 2, sourceStatus: 'failed', renderStatus: 'pending', videoUrl: null, downloadUrl: null, posterUrl: null, clipId: null, clipKind: null, error: { code: 'GENERATION_UNCERTAIN', message: 'Respons belum pulih.' } }, first] }
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(project)))
  render(<HyperframeWorkspace initialProject={project} generationEnabled />)
  fireEvent.click(screen.getByRole('button', { name: /View v1/ }))
  expect(screen.getByRole('link', { name: 'Unduh MP4 asli v1' }).getAttribute('href')).toBe('/download')
  expect((screen.getByLabelText('Ide video') as HTMLTextAreaElement).value).toBe('Kopi Pagi')
  fireEvent.change(screen.getByLabelText('Ide video'), { target: { value: 'Lebih cepat' } })
  expect((screen.getByRole('button', { name: 'Unduh MP4 asli' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Kembali ke v1' }))
  await waitFor(() => expect(screen.getByRole('link', { name: 'Unduh MP4 asli v1' })).toBeTruthy())
})
