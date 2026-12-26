// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { CandidateView } from '@/lib/candidates'
import { CandidatePreviewModal } from '@/components/CandidatePreviewModal'

const navigation = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => navigation }))

const candidate3: CandidateView = {
  id: 'candidate-3',
  rank: 3,
  startSec: 20,
  endSec: 80,
  score: 0.91,
  title: 'Candidate tiga',
  hookText: 'Hook candidate tiga',
  reason: 'Strong payoff',
  transcriptSlice: 'Transcript tiga',
  thumbnailStatus: 'ready',
  thumbnailUrl: '/api/candidates/candidate-3/thumbnail',
  previewStatus: 'pending',
  previewUrl: null,
}

const fetchMock = vi.fn<typeof fetch>()
const pause = vi.fn()
const play = vi.fn()
const load = vi.fn()

function jsonResponse(body: unknown, status = 200) {
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    }),
  )
}

function props(overrides: Partial<React.ComponentProps<typeof CandidatePreviewModal>> = {}) {
  return {
    candidate: candidate3,
    open: true,
    hasPrevious: true,
    hasNext: true,
    onOpenChange: vi.fn(),
    onPrevious: vi.fn(),
    onNext: vi.fn(),
    initialClipId: null,
    onClipResolved: vi.fn(),
    ...overrides,
  }
}

beforeEach(() => {
  fetchMock.mockReset()
  navigation.push.mockReset()
  navigation.refresh.mockReset()
  pause.mockReset()
  play.mockReset()
  load.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(pause)
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(play)
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(load)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('opening shows exact context but does not create a clip until Play', () => {
  render(<CandidatePreviewModal {...props()} />)
  expect(screen.getByRole('dialog', { name: candidate3.title })).toBeVisible()
  expect(screen.getByText('#3')).toBeVisible()
  expect(screen.getByText(candidate3.hookText)).toBeVisible()
  expect(screen.getByLabelText('skor 91')).toBeVisible()
  expect(screen.getByText('Strong payoff')).toBeVisible()
  expect(screen.getByText('1:00')).toBeVisible()
  expect(fetchMock).not.toHaveBeenCalled()
})

test('transcript suggestions show their origin without a quality score', () => {
  render(<CandidatePreviewModal {...props({ candidate: { ...candidate3, analysisOrigin: 'transcript_fallback' } })} />)
  expect(screen.getByText('Saran dari transkrip')).toBeVisible()
  expect(screen.queryByLabelText('skor 91')).toBeNull()
})

test('Play creates clip, polls ready, and never autoplays', async () => {
  const onClipResolved = vi.fn()
  fetchMock
    .mockImplementationOnce(() => jsonResponse({ clipId: 'clip-3', jobId: 'job-3' }, 201))
    .mockImplementationOnce(() => jsonResponse({
      clipId: 'clip-3',
      status: 'ready',
      url: '/api/clips/clip-3/segment',
      jobId: 'job-3',
      errorCode: null,
    }))
  render(<CandidatePreviewModal {...props({ onClipResolved })} />)
  fireEvent.click(screen.getByRole('button', { name: /Putar preview/i }))

  await waitFor(() => expect(screen.getByTestId('candidate-preview-video')).toHaveAttribute(
    'src',
    '/api/clips/clip-3/segment',
  ))
  expect(onClipResolved).toHaveBeenCalledWith(candidate3.id, 'clip-3')
  expect(play).not.toHaveBeenCalled()
})

test('Play on a deferred candidate uses its preview job and leaves the source clip untouched', async () => {
  const url = '/api/candidates/' + candidate3.id + '/preview'
  fetchMock.mockImplementationOnce(() => jsonResponse({
    candidateId: candidate3.id, status: 'pending', jobId: 'preview-job', url: null, errorCode: null,
  }, 202))
  fetchMock.mockImplementationOnce(() => jsonResponse({
    candidateId: candidate3.id, status: 'ready', jobId: 'preview-job', url: url + '-file', errorCode: null,
  }))
  const onClipResolved = vi.fn()
  render(<CandidatePreviewModal {...props({ candidate: { ...candidate3, previewStatus: 'deferred' }, onClipResolved })} />)
  fireEvent.click(screen.getByRole('button', { name: /Putar preview/i }))
  expect(await screen.findByTestId('candidate-preview-video', {}, { timeout: 3000 })).toHaveAttribute('src', url + '-file')
  expect(fetchMock.mock.calls.map(([target, options]) => [target, options?.method])).toEqual([[url, 'POST'], [url, 'GET']])
  expect(onClipResolved).not.toHaveBeenCalled()
})

test('transient status error retries with bounded delay', async () => {
  vi.useFakeTimers()
  fetchMock
    .mockImplementationOnce(() => jsonResponse({ clipId: 'clip-3', jobId: 'job-3' }, 201))
    .mockRejectedValueOnce(new Error('temporary network error'))
    .mockImplementationOnce(() => jsonResponse({
      clipId: 'clip-3', status: 'ready', url: '/api/clips/clip-3/segment',
      jobId: 'job-3', errorCode: null,
    }))
  render(<CandidatePreviewModal {...props()} />)
  fireEvent.click(screen.getByRole('button', { name: /Putar preview/i }))
  await act(async () => Promise.resolve())
  await act(async () => vi.advanceTimersByTimeAsync(1000))
  expect(screen.getByTestId('candidate-preview-video')).toHaveAttribute(
    'src', '/api/clips/clip-3/segment',
  )
})

test('terminal failure shows Retry and retry starts a fresh create request', async () => {
  fetchMock
    .mockImplementationOnce(() => jsonResponse({ clipId: 'clip-3', jobId: 'job-3' }, 201))
    .mockImplementationOnce(() => jsonResponse({
      clipId: 'clip-3', status: 'failed', url: null,
      jobId: 'job-3', errorCode: 'SEGMENT_FETCH_FAILED',
    }))
    .mockImplementationOnce(() => jsonResponse({ clipId: 'clip-3', jobId: 'job-4' }, 201))
    .mockImplementationOnce(() => jsonResponse({
      clipId: 'clip-3', status: 'ready', url: '/api/clips/clip-3/segment',
      jobId: 'job-4', errorCode: null,
    }))
  render(<CandidatePreviewModal {...props()} />)
  fireEvent.click(screen.getByRole('button', { name: /Putar preview/i }))
  const retry = await screen.findByRole('button', { name: 'Coba lagi' })
  fireEvent.click(retry)
  await screen.findByTestId('candidate-preview-video')
  expect(fetchMock.mock.calls.filter(([url]) => url === '/api/clips')).toHaveLength(2)
})

test('Next pauses video and does not fetch the destination candidate', async () => {
  const onNext = vi.fn()
  fetchMock
    .mockImplementationOnce(() => jsonResponse({ clipId: 'clip-3', jobId: null }, 201))
    .mockImplementationOnce(() => jsonResponse({
      clipId: 'clip-3', status: 'ready', url: '/api/clips/clip-3/segment',
      jobId: null, errorCode: null,
    }))
  render(<CandidatePreviewModal {...props({ onNext })} />)
  fireEvent.click(screen.getByRole('button', { name: /Putar preview/i }))
  await screen.findByTestId('candidate-preview-video')
  fetchMock.mockClear()
  fireEvent.click(screen.getByRole('button', { name: /Candidate berikutnya/i }))
  expect(pause).toHaveBeenCalled()
  expect(onNext).toHaveBeenCalledOnce()
  expect(fetchMock).not.toHaveBeenCalled()
})

test('opening a known clip prepares its source again and arrow keys respect boundaries', async () => {
  fetchMock
    .mockImplementationOnce(() => jsonResponse({ clipId: 'clip-3', jobId: 'job-3' }, 201))
    .mockImplementationOnce(() => jsonResponse({ projectId: 'project-3', revisionId: 'revision-3', clipId: 'clip-3' }, 201))
  const onPrevious = vi.fn()
  render(
    <CandidatePreviewModal
      {...props({ initialClipId: 'clip-3', hasNext: false, onPrevious })}
    />,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Edit klip' }))
  expect(fetchMock).toHaveBeenCalledWith('/api/clips', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ candidateId: candidate3.id, clipId: 'clip-3' }),
  }))
  await waitFor(() => expect(navigation.push).toHaveBeenCalledWith('/editor?project=project-3&revision=revision-3'))
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowLeft' })
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowRight' })
  expect(onPrevious).toHaveBeenCalledOnce()
})

test('promotion failure keeps the candidate edit action recoverable', async () => {
  fetchMock
    .mockImplementationOnce(() => jsonResponse({ clipId: 'clip-3', jobId: 'job-3' }, 201))
    .mockImplementationOnce(() => jsonResponse({ error: { message: 'Promotion failed.' } }, 500))
    .mockImplementationOnce(() => jsonResponse({ clipId: 'clip-3', jobId: 'job-4' }, 201))
    .mockImplementationOnce(() => jsonResponse({ projectId: 'project-3', revisionId: 'revision-3', clipId: 'clip-3' }, 201))
  const onClipResolved = vi.fn()
  render(<CandidatePreviewModal {...props({ initialClipId: 'clip-3', onClipResolved })} />)

  fireEvent.click(screen.getByRole('button', { name: 'Edit klip' }))
  await screen.findByText('Promotion failed.')
  expect(screen.getByRole('button', { name: 'Edit klip' })).toBeEnabled()

  fireEvent.click(screen.getByRole('button', { name: 'Edit klip' }))
  await waitFor(() => expect(navigation.push).toHaveBeenCalledWith('/editor?project=project-3&revision=revision-3'))
  expect(onClipResolved).toHaveBeenCalledWith(candidate3.id, 'clip-3')
})

test('keeps the source video mounted when the portrait render finishes', () => {
  const sourcePreviewUrl = '/api/candidates/' + candidate3.id + '/source-file'
  const portraitUrl = '/api/candidates/' + candidate3.id + '/preview-file'
  const initial = props({ candidate: { ...candidate3, sourcePreviewUrl } })
  const { rerender } = render(<CandidatePreviewModal {...initial} />)
  const video = screen.getByTestId('candidate-preview-video')
  expect(video).toHaveAttribute('src', sourcePreviewUrl)
  rerender(<CandidatePreviewModal {...initial} candidate={{ ...initial.candidate, previewUrl: portraitUrl }} />)
  expect(screen.getByTestId('candidate-preview-video')).toBe(video)
  expect(video).toHaveAttribute('src', sourcePreviewUrl)
})

test('pre-rendered candidate plays instantly without creating a clip', () => {
  const prerendered: CandidateView = {
    ...candidate3,
    previewStatus: 'ready',
    previewUrl: '/api/candidates/candidate-3/preview-file',
  }
  render(<CandidatePreviewModal {...props({ candidate: prerendered })} />)
  // Video langsung muncul tanpa tombol Putar dan tanpa panggilan fetch.
  expect(screen.getByTestId('candidate-preview-video')).toHaveAttribute(
    'src',
    '/api/candidates/candidate-3/preview-file',
  )
  expect(screen.getByTestId('candidate-preview-video')).toHaveAttribute('autoplay')
  expect(screen.getByTestId('candidate-preview-video')).toHaveAttribute('playsinline')
  expect(screen.getByTestId('candidate-preview-media')).toHaveClass('h-[48svh]', 'sm:aspect-[9/16]')
  expect(screen.queryByRole('button', { name: /Putar preview/i })).toBeNull()
  expect(fetchMock).not.toHaveBeenCalled()
})

test('a broken portrait automatically plays the authorized original once and stays on the candidate', () => {
  const sourcePreviewUrl = `/api/candidates/${candidate3.id}/source-file`
  const candidate: CandidateView = {
    ...candidate3, savedClipId: 'clip-3', previewStatus: 'ready',
    previewUrl: '/api/candidates/candidate-3/preview-file', sourcePreviewUrl,
  }
  render(<CandidatePreviewModal {...props({ candidate, initialClipId: 'clip-3' })} />)
  fireEvent.error(screen.getByTestId('candidate-preview-video'))
  const fallback = screen.getByTestId('candidate-preview-video')
  expect(fallback).toHaveAttribute('src', sourcePreviewUrl)
  expect(fallback).toHaveAttribute('autoplay')
  expect(screen.getByRole('dialog', { name: candidate.title })).toBeVisible()
  fireEvent.error(fallback)
  expect(screen.queryByTestId('candidate-preview-video')).toBeNull()
  expect(screen.getByRole('button', { name: 'Siapkan pratinjau' })).toBeEnabled()
  expect(fetchMock).not.toHaveBeenCalled()
})

test('a failed portrait preparation discovers an authorized original that became available', async () => {
  const target = `/api/candidates/${candidate3.id}/preview`
  fetchMock
    .mockImplementationOnce(() => jsonResponse({ candidateId: candidate3.id, status: 'failed', errorCode: 'INTERNAL' }))
    .mockImplementationOnce(() => jsonResponse({ candidateId: candidate3.id, status: 'ready', sourceReady: true, prerendered: false }))
  render(<CandidatePreviewModal {...props({ candidate: { ...candidate3, previewStatus: 'deferred' } })} />)
  fireEvent.click(screen.getByRole('button', { name: /Putar preview/i }))
  expect(await screen.findByTestId('candidate-preview-video')).toHaveAttribute('src', `/api/candidates/${candidate3.id}/source-file`)
  expect(fetchMock.mock.calls.map(([url, options]) => [url, options?.method])).toEqual([[target, 'POST'], [target, 'GET']])
})

test('a viewer without source entitlement can request candidate preparation again', async () => {
  const target = `/api/candidates/${candidate3.id}/preview`
  const candidate: CandidateView = { ...candidate3, previewStatus: 'ready', previewUrl: target + '-file' }
  fetchMock
    .mockImplementationOnce(() => jsonResponse({ candidateId: candidate3.id, status: 'deferred', url: null }))
    .mockImplementationOnce(() => jsonResponse({ candidateId: candidate3.id, status: 'ready', url: target + '-file' }))
  render(<CandidatePreviewModal {...props({ candidate })} />)
  fireEvent.error(screen.getByTestId('candidate-preview-video'))
  const retry = await screen.findByRole('button', { name: 'Siapkan pratinjau' })
  expect(screen.queryByTestId('candidate-preview-video')).toBeNull()
  fireEvent.click(retry)
  expect(await screen.findByTestId('candidate-preview-video')).toHaveAttribute('src', target + '-file')
  expect(fetchMock.mock.calls.map(([url, options]) => [url, options?.method])).toEqual([[target, 'GET'], [target, 'POST']])
})

test('an explicit preview tracks the source job after the batch preview failed', async () => {
  fetchMock.mockImplementation(async (url) => {
    if (url === '/api/clips') return jsonResponse({ clipId: 'clip-3', jobId: 'new-segment' }, 201)
    return url === '/api/clips/clip-3/preview?source=segment'
      ? jsonResponse({ clipId: 'clip-3', status: 'ready', url: '/api/clips/clip-3/segment', jobId: 'new-segment' })
      : jsonResponse({ clipId: 'clip-3', status: 'failed', url: null, jobId: 'old-batch', errorCode: 'SEGMENT_FETCH_FAILED' })
  })
  render(<CandidatePreviewModal {...props({ candidate: { ...candidate3, previewStatus: 'failed' } })} />)
  fireEvent.click(screen.getByRole('button', { name: /Putar preview/i }))

  expect(await screen.findByTestId('candidate-preview-video')).toHaveAttribute('src', '/api/clips/clip-3/segment')
})
