import { expect, test } from 'vitest'
import { editorAccess } from '../lib/generation/access'

function policySql(tier: { access: boolean; manual: boolean }) {
  return (() => Promise.resolve([{ tier }])) as never
}

test('promotion uses manual access when generation is disabled', async () => {
  await expect(editorAccess(
    policySql({ access: true, manual: true }),
    new Request('https://app.test/api/hyperframes/projects/promote-candidate', { method: 'POST' }),
    ['promote-candidate'], false,
  )).resolves.toBeUndefined()
})

test('promotion is paused when manual access is disabled', async () => {
  await expect(editorAccess(
    policySql({ access: true, manual: false }),
    new Request('https://app.test/api/hyperframes/projects/promote-candidate', { method: 'POST' }),
    ['promote-candidate'], false,
  )).rejects.toMatchObject({ code: 'ACTION_PAUSED', status: 403 })
})
