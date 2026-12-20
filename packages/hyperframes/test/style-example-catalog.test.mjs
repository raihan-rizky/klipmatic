import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {test} from 'vitest'

const root = new URL('../../../', import.meta.url)
const json = async path => JSON.parse(await readFile(new URL(path, root), 'utf8'))

test('every selectable motion profile has a unique, decodable-media pair and a described poster', async () => {
  const catalog = await json('packages/hyperframes/assets/luna-profiles.json')
  const manifest = await json('packages/hyperframes/assets/style-examples.json')
  const profiles = catalog.profiles.filter(p => p.sourceId || ['editorial-cutout', 'animation-diagram'].includes(p.id))
  assert.deepEqual(Object.keys(manifest).sort(), profiles.map(p => p.id).sort())
  const clips = new Set()
  const posters = new Set()
  const descriptions = new Set()
  for (const { id } of profiles) {
    const { clip, poster, description, frame } = manifest[id]
    assert.ok(description.length > 20 && !descriptions.has(description), id)
    descriptions.add(description)
    assert.ok(Number.isInteger(frame) && frame >= 0 && frame < 150, id)
    for (const [url, extension, seen] of [[clip, 'mp4', clips], [poster, 'webp', posters]]) {
      assert.ok(url.startsWith('/style-examples/' + id + '/') && url.endsWith('.' + extension), url)
      const bytes = await readFile(new URL('apps/web/public' + url, root))
      const signature = extension === 'mp4' ? 'ftyp' : 'WEBP'
      assert.ok(bytes.subarray(0, 16).includes(Buffer.from(signature)), url)
      const hash = Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex')
      assert.ok(!seen.has(hash), 'Duplicate media for ' + id)
      seen.add(hash)
    }
  }
})
