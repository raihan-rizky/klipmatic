import { expect, test } from 'vitest'
import { editorClipHref, editorHref, editorReturnPath } from '../lib/hyperframes/editorLocation'

const project = 'aaaa0000-1111-4222-8333-444444444444'
const revision = 'bbbb0000-1111-4222-8333-444444444444'

test('reconstructs the bookmarked project and revision after login', () => {
  const target = '/editor?project=' + project + '&revision=' + revision
  expect(editorHref(project, revision)).toBe(target)
  expect(editorReturnPath(target)).toBe(target)
  expect(editorReturnPath('/clips/' + revision)).toBe('/clips/' + revision)
})

test('restores a candidate draft destination and rejects mixed editor inputs', () => {
  const href = editorClipHref(revision)
  expect(href).toBe('/editor?clip=' + revision)
  expect(editorReturnPath(href)).toBe(href)
  expect(editorReturnPath(href + '&project=' + project)).toBe('/')
  expect(editorReturnPath('/editor?clip=invalid')).toBe('/')
})

test.each([undefined, 'https://example.org', '//example.org/editor', '/login', '/editor?project=bad', '/editor?revision=' + revision])('uses home for an invalid editor destination', value => {
  expect(editorReturnPath(value)).toBe('/')
})
