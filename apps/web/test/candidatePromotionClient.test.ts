import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { promoteCandidateClip } from '../lib/candidatePreviewClient'

const fetchMock = vi.fn<typeof fetch>()

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('crypto', { randomUUID: () => 'request-key' })
})

afterEach(() => vi.unstubAllGlobals())

test('promotes a clip with a fresh request key and validates the wrapper response', async () => {
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
    projectId: 'project', revisionId: 'revision', clipId: 'clip',
  }), { status: 201, headers: { 'content-type': 'application/json' } }))

  await expect(promoteCandidateClip('clip')).resolves.toEqual({
    projectId: 'project', revisionId: 'revision', clipId: 'clip',
  })
  expect(fetchMock).toHaveBeenCalledWith('/api/hyperframes/projects/promote-candidate', expect.objectContaining({
    method: 'POST',
    body: JSON.stringify({ clipId: 'clip', requestKey: 'request-key' }),
  }))
})

test('surfaces the server error when promotion fails', async () => {
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'Promotion failed.' } }), { status: 500 }))
  await expect(promoteCandidateClip('clip')).rejects.toThrow('Promotion failed.')
})
