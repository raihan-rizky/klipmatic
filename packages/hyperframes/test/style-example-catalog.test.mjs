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
  for (const { id, sourceId, sourceUrl, sourceName, palette } of profiles) {
    const { clip, poster, description, frame, frameCount, durationMs, sourceDigest, sourceFile, width, height } = manifest[id]
    assert.ok(sourceName && palette.length >= 3 && palette.every(color => /^#[a-f0-9]{6}$/i.test(color)), id)
    const repo = sourceId ? 'doorlessai/explainer-video' : 'lemomo-ai/lemo-opuscar'
    const slug = sourceId ?? (id === 'animation-diagram' ? 'assembly-line-diagram' : 'papercut-red')
    assert.equal(sourceUrl, 'https://github.com/' + repo + '/tree/' + catalog.sourceRevisions[repo] + '/styles/' + slug)
    assert.ok(sourceId ? sourceFile.endsWith('/docs/cards/' + slug + '.webp') : sourceFile.includes('/releases/assets/'), id)
    assert.match(sourceDigest, sourceId ? /^[0-9a-f]{40}$/ : /^[0-9a-f]{64}$/)
    assert.ok(width > height && durationMs > 0 && frameCount >= 2, id)
    assert.ok(description.length > 20 && !descriptions.has(description), id)
    descriptions.add(description)
    assert.ok(Number.isInteger(frame) && frame >= 0 && frame < frameCount, id)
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
}, 30_000)
