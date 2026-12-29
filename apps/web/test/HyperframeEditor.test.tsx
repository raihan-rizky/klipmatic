// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import type { ReactNode } from 'react'
import { HyperframeEditor } from '../components/hyperframes/HyperframeEditor'
import { DEFAULT_DRAFT, type HyperframeProjectDto, type HyperframeRevisionDto } from '../lib/hyperframes/types'

vi.mock('@/components/ClipEditor', () => ({
  ClipEditor: ({ clipId, promptPanel }: { clipId: string; promptPanel?: ReactNode }) => <section aria-label={clipId}>{promptPanel}</section>,
}))
const { saveWorking } = vi.hoisted(() => ({ saveWorking: vi.fn(async () => {}) }))
vi.mock('@/components/hyperframes/LayerBoard', async () => {
  const { useEffect } = await import('react')
  return { LayerBoard: ({ revisionId, saveGuard }: {
    revisionId: string; saveGuard: { current: (() => Promise<void>) | null }
  }) => {
    useEffect(() => {
      saveGuard.current = saveWorking
      return () => { saveGuard.current = null }
    }, [saveGuard])
    return <section aria-label={'Lapisan ' + revisionId} />
  } }
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); sessionStorage.clear(); history.replaceState(null, '', '/') })
const draft = { ...DEFAULT_DRAFT, prompt: 'Kopi pagi' }
const revision: HyperframeRevisionDto = { id: 'v1', number: 1, input: draft, sourceStatus: 'ready', renderStatus: 'rendering', starterVersion: null, posterUrl: null, videoUrl: null, downloadUrl: null, clipId: null, clipKind: null, error: null, createdAt: '' }
const project: HyperframeProjectDto = { id: 'project', title: 'Kopi', draft, draftVersion: 1, activeRevisionId: 'v1', selectedRevisionId: 'v1', revisions: [revision] }

test('direct entry displays the prompt and an empty timeline without creating a project', () => {
  const fetcher = vi.fn()
  vi.stubGlobal('fetch', fetcher)
  render(<HyperframeEditor ownerId="owner" generationEnabled />)
  expect(screen.getByLabelText('Project prompt')).toBeTruthy()
  expect(screen.getByRole('region', { name: 'Empty timeline' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Empty layer', pressed: true })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Layer styles' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Style · Auto' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Settings · 9:16 · 15s' })).toBeTruthy()
  expect((screen.getByRole('button', { name: 'Generate preview' }) as HTMLButtonElement).disabled).toBe(true)
  expect(screen.getByRole('slider', { name: 'Generation mode' }).getAttribute('aria-valuetext')).toBe('Medium')
  expect((screen.getByRole('checkbox', { name: 'Refine' }) as HTMLInputElement).checked).toBe(true)
  expect(screen.getByRole('button', { name: 'Generate with my API key' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Generate with starters' })).toBeNull()
  expect(fetcher).not.toHaveBeenCalled()
})

test.each(['Auto', 'BlockFrame', 'Editable starters', 'Diagram Animasi', 'Editorial Cutout'])('submits %s from the same preview button', async style => {
  const saved = { ...project, draft: { ...draft, starterId: 'blockframe' }, activeRevisionId: null, selectedRevisionId: null, revisions: [] }
  const submitted = vi.fn()
  const fetcher = vi.fn(async (url: string, init: RequestInit = {}) => {
    if (init.method === 'PATCH') return Response.json({ ...saved, draft: JSON.parse(String(init.body)).draft, draftVersion: 2 })
    if (url.endsWith('/revisions') && init.method === 'POST') {
      submitted(JSON.parse(String(init.body)).draft)
      return Response.json({ revisionId: 'v2', jobId: 'job', layered: true })
    }
    return Response.json(saved)
  })
  vi.stubGlobal('fetch', fetcher)
  render(<HyperframeEditor ownerId="owner" initialProject={saved} generationEnabled />)
  const opener = screen.getByRole('button', { name: 'Style · BlockFrame' })
  if (style !== 'BlockFrame') {
    fireEvent.click(opener)
    const choice = await screen.findByRole('button', { name: style === 'Diagram Animasi' || style === 'Editorial Cutout' ? 'Pilih ' + style : style })
    fireEvent.click(choice)
    fireEvent.click(screen.getByRole('button', { name: 'Apply ' + style }))
    await waitFor(() => expect(document.activeElement).toBe(opener))
  }
  expect(submitted).not.toHaveBeenCalled()
  fireEvent.change(screen.getByRole('slider', { name: 'Generation mode' }), { target: { value: '3' } })
  fireEvent.click(screen.getByRole('checkbox', { name: 'Refine' }))
  fireEvent.click(screen.getByRole('button', { name: 'Generate preview' }))
  await waitFor(() => expect(submitted).toHaveBeenCalledTimes(1))
  const motionStyle = style === 'Diagram Animasi' ? 'animation-diagram' : style === 'Editorial Cutout' ? 'editorial-cutout' : undefined
  expect(submitted.mock.calls[0]![0]).toMatchObject({
    generationQuality: 'max', refinePrompts: false,
    prompt: draft.prompt, output: draft.output, starterId: style === 'Auto' || motionStyle ? null : 'blockframe',
  })
  expect(submitted.mock.calls[0]![0].motionStyleId).toBe(motionStyle)
  expect(submitted.mock.calls[0]![0].generationMode).toBe(style === 'Editable starters' ? 'modules' : undefined)
})

test.each(['Auto', 'BlockFrame', 'Editable starters'])('clears the selected motion style after switching to %s', async style => {
  const saved: HyperframeProjectDto = { ...project, draft: { ...draft, motionStyleId: 'editorial-cutout' }, activeRevisionId: null, selectedRevisionId: null, revisions: [] }
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(saved)))
  render(<HyperframeEditor ownerId="owner" initialProject={saved} generationEnabled />)
  fireEvent.click(screen.getByRole('button', { name: 'Style · Editorial Cutout' }))
  fireEvent.click(await screen.findByRole('button', { name: style === 'BlockFrame' ? 'Pilih BlockFrame' : style }))
  fireEvent.click(screen.getByRole('button', { name: 'Apply ' + style }))
  expect(screen.getByRole('button', { name: 'Style · ' + style })).toBeTruthy()
})

test('opens the first ready clip once and carries the next prompt and file into the editor', async () => {
  history.replaceState({ __NA: true }, '')
  const replace = vi.spyOn(history, 'replaceState')
  let ready = false
  const fetcher = vi.fn(async (url: string, init: RequestInit = {}) => {
    if (url.endsWith('/timeline')) return Response.json({ clipId: 'first-clip' })
    return Response.json(ready ? { ...project, activeRevisionId: null, revisions: [{ ...revision, renderStatus: 'ready' }] } : project)
  })
  vi.stubGlobal('fetch', fetcher)
  render(<HyperframeEditor initialProject={project} ownerId="owner" generationEnabled />)
  fireEvent.change(screen.getByLabelText('Project prompt'), { target: { value: 'Follow-up idea' } })
  const file = new File(['fixture'], 'logo.png', { type: 'image/png' })
  fireEvent.change(screen.getByLabelText(/Images or logo/), { target: { files: [file] } })
  ready = true
  fireEvent(window, new Event('online'))
  await screen.findByRole('region', { name: 'first-clip' }, { timeout: 5000 })
  const versions = screen.getByRole('button', { name: 'Versi proyek' })
  expect(versions.getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByRole('dialog', { name: 'Versi proyek' })).toBeNull()
  fireEvent.click(versions)
  const panel = screen.getByRole('dialog', { name: 'Versi proyek' })
  expect((screen.getByLabelText('Project prompt') as HTMLTextAreaElement).value).toBe('Follow-up idea')
  expect(screen.getByText('logo.png')).toBeTruthy()
  fireEvent.keyDown(panel, { key: 'Escape' })
  await waitFor(() => expect(document.activeElement).toBe(versions))
  expect(location.pathname).toBe('/clips/first-clip')
  expect(replace).toHaveBeenCalledWith(null, '', '/clips/first-clip')
  expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/timeline'))).toHaveLength(1)
})

test('candidate-linked revisions mount ClipEditor without opening a generated timeline', async () => {
  const candidate = { ...revision, id: 'candidate-revision', sourceStatus: 'pending' as const, renderStatus: 'pending' as const,
    clipId: 'candidate-clip', clipKind: 'candidate' as const }
  const candidateProject: HyperframeProjectDto = { ...project, activeRevisionId: null, selectedRevisionId: candidate.id, revisions: [candidate] }
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(candidateProject))
  vi.stubGlobal('fetch', fetcher)
  history.replaceState(null, '', '/editor?project=project&revision=candidate-revision')

  render(<HyperframeEditor ownerId="owner" initialProject={candidateProject} targetRevisionId={candidate.id} generationEnabled={false} />)
  await screen.findByRole('region', { name: 'candidate-clip' })

  expect(fetcher.mock.calls.some(([url]) => String(url).endsWith('/timeline'))).toBe(false)
  expect(location.pathname + location.search).toBe('/editor?project=project&revision=candidate-revision')
  fireEvent.click(screen.getByRole('button', { name: 'Versi proyek' }))
  expect((screen.getByRole('button', { name: 'Generate new version' }) as HTMLButtonElement).disabled).toBe(true)
})

test('candidate-linked failures do not expose generated retry or render actions', async () => {
  const candidate = { ...revision, id: 'candidate-revision', sourceStatus: 'failed' as const, renderStatus: 'pending' as const,
    clipId: 'candidate-clip', clipKind: 'candidate' as const, error: { code: 'SEGMENT_FETCH_FAILED', message: 'Segment gagal.' } }
  const candidateProject: HyperframeProjectDto = { ...project, activeRevisionId: null, selectedRevisionId: candidate.id, revisions: [candidate] }
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(candidateProject)))
  render(<HyperframeEditor ownerId="owner" initialProject={candidateProject} targetRevisionId={candidate.id} generationEnabled />)
  await screen.findByRole('region', { name: 'candidate-clip' })

  fireEvent.click(screen.getByRole('button', { name: 'Versi proyek' }))
  const panel = within(screen.getByRole('dialog', { name: 'Versi proyek' }))
  expect(panel.queryByRole('button', { name: 'Retry with Luna' })).toBeNull()
  expect(panel.queryByRole('button', { name: 'Render MP4' })).toBeNull()
})

test('retries a failed render in place and keeps a later ready revision off the open timeline', async () => {
  const failed = { ...revision, renderStatus: 'failed' as const, error: { code: 'RENDER_FAILED', message: 'Render gagal.' } }
  const ready = { ...revision, renderStatus: 'ready' as const }
  const followUp = { ...ready, id: 'v2', number: 2 }
  let revisions = [failed] as HyperframeRevisionDto[]
  const fetcher = vi.fn(async (url: string) => {
    if (url.endsWith('/retry-render')) {
      revisions = [ready]
      return Response.json({ revisionId: revision.id, jobId: 'retry' })
    }
    if (url.endsWith('/timeline')) return Response.json({ clipId: 'first-clip' })
    return Response.json({ ...project, activeRevisionId: null, revisions })
  })
  vi.stubGlobal('fetch', fetcher)
  render(<HyperframeEditor ownerId="owner" initialProject={{ ...project, activeRevisionId: null, revisions }} generationEnabled />)
  fireEvent.change(screen.getByLabelText('Project prompt'), { target: { value: 'Idea for v2' } })
  fireEvent.click(screen.getByRole('button', { name: 'Coba render lagi' }))
  await screen.findByRole('region', { name: 'first-clip' })
  fireEvent.click(screen.getByRole('button', { name: 'Versi proyek' }))
  expect((screen.getByLabelText('Project prompt') as HTMLTextAreaElement).value).toBe('Idea for v2')
  revisions = [followUp, ready]
  fireEvent(window, new Event('online'))
  await screen.findByText('v2')
  expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/timeline')).map(([url]) => url)).toEqual(['/api/hyperframes/projects/project/revisions/v1/timeline'])
  expect(location.pathname).toBe('/clips/first-clip')
})

test('keeps a draft conflict actionable after the target opens', async () => {
  let ready = false
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith('/timeline')) return Response.json({ clipId: 'first-clip' })
    if (init.method === 'PATCH') return Response.json({ error: { code: 'DRAFT_CONFLICT', message: 'Draft berubah.' } }, { status: 409 })
    return Response.json({ ...project, draft: { ...draft, prompt: 'Saved elsewhere' }, revisions: [{ ...revision, renderStatus: ready ? 'ready' : 'rendering' }] })
  }))
  render(<HyperframeEditor ownerId="owner" initialProject={project} generationEnabled />)
  fireEvent.change(screen.getByLabelText('Project prompt'), { target: { value: 'Local edits' } })
  await screen.findByText('Draft berubah.', {}, { timeout: 3000 })
  ready = true
  fireEvent(window, new Event('online'))
  const panel = await screen.findByRole('dialog', { name: 'Versi proyek' })
  expect((screen.getByLabelText('Project prompt') as HTMLTextAreaElement).value).toBe('Local edits')
  expect(within(panel).getByRole('alert').textContent).toContain('Draft berubah.')
  fireEvent.click(screen.getByRole('button', { name: 'Muat draft tersimpan' }))
  await waitFor(() => expect((screen.getByLabelText('Project prompt') as HTMLTextAreaElement).value).toBe('Saved elsewhere'))
})

test('opens the bookmarked revision even when a different revision has a receipt', async () => {
  const requestKey = crypto.randomUUID()
  const key = 'hyperframes:owner:project:pending'
  sessionStorage.setItem(key, JSON.stringify({ originRevisionId: 'v2', url: '/api/hyperframes/projects/project/revisions', body: { requestKey } }))
  const v1 = { ...revision, renderStatus: 'ready' as const }
  const v2 = { ...v1, id: 'v2', number: 2 }
  const current = { ...project, selectedRevisionId: v2.id, activeRevisionId: null, revisions: [v2, v1] }
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/requests/' + requestKey)) return Response.json({ receipt: { revisionId: 'v2', jobId: 'job' } })
    if (url.endsWith('/timeline')) return Response.json({ clipId: url.endsWith('/v1/timeline') ? 'bookmarked' : 'wrong-clip' })
    return Response.json(current)
  }))
  render(<HyperframeEditor ownerId="owner" targetRevisionId="v1" initialProject={current} generationEnabled />)
  await screen.findByRole('region', { name: 'bookmarked' })
  expect(sessionStorage.getItem(key)).toBeNull()
})

test('a layered successor opens from the legacy clip editor', async () => {
  const ready = { ...revision, renderStatus: 'ready' as const }
  const next = { ...revision, id: 'v2', number: 2, layered: true, sourceStatus: 'pending' as const }
  let revisions = [ready]
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    if (url.endsWith('/timeline')) return Response.json({ clipId: 'legacy-clip' })
    if (url.endsWith('/revisions') && init.method === 'POST') {
      revisions = [ready, { ...next, renderStatus: 'ready' }]
      return Response.json({ revisionId: next.id, jobId: 'layers-job', layered: true })
    }
    return Response.json({ ...project, activeRevisionId: null, revisions })
  }))
  render(<HyperframeEditor ownerId="owner" initialProject={{ ...project, activeRevisionId: null, revisions }} generationEnabled />)
  await screen.findByRole('region', { name: 'legacy-clip' })
  fireEvent.click(screen.getByRole('button', { name: 'Versi proyek' }))
  fireEvent.change(screen.getByLabelText('Project prompt'), { target: { value: 'Layered successor' } })
  fireEvent.click(screen.getByRole('button', { name: 'Generate new version' }))
  await screen.findByRole('region', { name: 'Lapisan v2' })
  expect(new URL(location.href).searchParams.get('revision')).toBe('v2')
})

test('switching a layered revision waits for its pending edits and stays on a save failure', async () => {
  const v1 = { ...revision, layered: true, renderStatus: 'pending' as const }
  const v2 = { ...v1, id: 'v2', number: 2 }
  const current = { ...project, activeRevisionId: null, revisions: [v2, v1] }
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(current)))
  saveWorking.mockRejectedValueOnce(new Error('Conflict')).mockResolvedValueOnce(undefined)
  render(<HyperframeEditor ownerId="owner" initialProject={current} generationEnabled />)
  await screen.findByRole('region', { name: 'Lapisan v1' })
  const switcher = screen.getByRole('button', { name: 'View v2, Layers ready' })
  fireEvent.click(switcher)
  await waitFor(() => expect(saveWorking).toHaveBeenCalledTimes(1))
  expect(screen.getByRole('region', { name: 'Lapisan v1' })).toBeTruthy()
  fireEvent.click(switcher)
  await screen.findByRole('region', { name: 'Lapisan v2' })
  expect(saveWorking).toHaveBeenCalledTimes(2)
})
