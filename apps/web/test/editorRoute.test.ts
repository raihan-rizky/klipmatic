import { beforeEach, expect, test, vi } from 'vitest'

const navigation = vi.hoisted(() => ({
  redirect: vi.fn((url: string) => { throw new Error('REDIRECT:' + url) }),
  notFound: vi.fn(() => { throw new Error('NOT_FOUND') }),
}))
const currentAppUser = vi.hoisted(() => vi.fn(async () => ({ id: 'owner', guest: false, operator: false })))
const tierFor = vi.hoisted(() => vi.fn(async () => ({ access: true, manual: true, export: true, generate: false })))
const findCandidatePromotion = vi.hoisted(() => vi.fn())
const sql = vi.hoisted(() => vi.fn(async () => [{ id: 'clip' }]))

vi.mock('next/navigation', () => navigation)
vi.mock('@/lib/auth/currentUser', () => ({ currentAppUser }))
vi.mock('@/lib/generation/access', () => ({ tierFor }))
vi.mock('@/lib/db', () => ({ sql }))
vi.mock('@/lib/hyperframes/promotion', () => ({ findCandidatePromotion }))
vi.mock('@/components/ClipEditor', () => ({ ClipEditor: (props: { clipId: string }) => ({ type: 'ClipEditor', props }) }))
vi.mock('@/components/hyperframes/HyperframeEditor', () => ({ HyperframeEditor: () => null }))
vi.mock('@/components/StatePanel', () => ({ StatePanel: () => null }))
vi.mock('@/lib/hyperframes/projects', () => ({ getHyperframeProject: vi.fn() }))
vi.mock('@/lib/generation/allowance', () => ({ allowance: vi.fn(async () => null) }))
vi.mock('@/lib/hyperframes/exportMode', () => ({ hyperframeExportMode: vi.fn(() => 'legacy') }))

import EditorPage from '../app/editor/page'
import ClipPage from '../app/clips/[id]/page'

beforeEach(() => {
  vi.clearAllMocks()
  currentAppUser.mockResolvedValue({ id: 'owner', guest: false, operator: false })
  tierFor.mockResolvedValue({ access: true, manual: true, export: true, generate: false })
  sql.mockResolvedValue([{ id: 'clip' }])
})

const clip = '11111111-1111-4111-8111-111111111111'
const project = '22222222-2222-4222-8222-222222222222'
const revision = '33333333-3333-4333-8333-333333333333'

test('promoted /editor?clip links redirect to the canonical project revision', async () => {
  findCandidatePromotion.mockResolvedValueOnce({ projectId: project, revisionId: revision })
  await expect(EditorPage({ searchParams: Promise.resolve({ clip }) })).rejects.toThrow(
    `REDIRECT:/editor?project=${project}&revision=${revision}`,
  )
  expect(findCandidatePromotion).toHaveBeenCalledWith(sql, 'owner', clip)
})

test('/clips links redirect only when the owner has a promotion', async () => {
  findCandidatePromotion.mockResolvedValueOnce({ projectId: project, revisionId: revision })
  await expect(ClipPage({ params: Promise.resolve({ id: clip }) })).rejects.toThrow(
    `REDIRECT:/editor?project=${project}&revision=${revision}`,
  )
})

test('unpromoted clip links keep the legacy candidate editor', async () => {
  findCandidatePromotion.mockResolvedValueOnce(null)
  const result = await ClipPage({ params: Promise.resolve({ id: clip }) })
  expect(result).toMatchObject({ props: { clipId: clip } })
})

test('editor clip ownership is checked before a promotion lookup', async () => {
  sql.mockResolvedValueOnce([])
  await expect(EditorPage({ searchParams: Promise.resolve({ clip }) })).rejects.toThrow('NOT_FOUND')
  expect(findCandidatePromotion).not.toHaveBeenCalled()
})
