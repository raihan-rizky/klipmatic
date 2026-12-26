// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { CreateClipButton } from '../components/CreateClipButton'

const { createPreviewClip, promoteCandidateClip } = vi.hoisted(() => ({
  createPreviewClip: vi.fn(), promoteCandidateClip: vi.fn(),
}))
vi.mock('@/lib/candidatePreviewClient', () => ({ createPreviewClip, promoteCandidateClip }))
vi.mock('@/lib/hyperframes/editorLocation', () => ({ editorHref: (project: string, revision: string) => `/editor?project=${project}&revision=${revision}` }))

afterEach(() => {
  cleanup()
  createPreviewClip.mockReset()
  promoteCandidateClip.mockReset()
})

test('creates and promotes a candidate before navigating to the project editor', async () => {
  createPreviewClip.mockResolvedValueOnce({ clipId: 'clip-1', jobId: null })
  promoteCandidateClip.mockResolvedValueOnce({ projectId: 'project-1', revisionId: 'revision-1', clipId: 'clip-1' })
  const assign = vi.fn()
  Object.defineProperty(window, 'location', { configurable: true, value: { assign } })
  render(<CreateClipButton candidateId="candidate-1" />)

  fireEvent.click(screen.getByRole('button', { name: 'Edit klip' }))
  await waitFor(() => expect(assign).toHaveBeenCalledWith('/editor?project=project-1&revision=revision-1'))
  expect(createPreviewClip).toHaveBeenCalledWith('candidate-1', undefined, undefined)
  expect(promoteCandidateClip).toHaveBeenCalledWith('clip-1')
})

test('promotion errors leave the candidate action enabled for retry', async () => {
  createPreviewClip.mockResolvedValue({ clipId: 'clip-1', jobId: null })
  promoteCandidateClip.mockRejectedValueOnce(new Error('Promotion failed.'))
  render(<CreateClipButton candidateId="candidate-1" />)

  fireEvent.click(screen.getByRole('button', { name: 'Edit klip' }))
  await screen.findByRole('alert')
  expect(screen.getByRole('button', { name: 'Edit klip' })).toBeEnabled()
})
