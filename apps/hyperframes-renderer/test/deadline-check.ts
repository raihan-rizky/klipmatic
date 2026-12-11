import { readdir, readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { runComposition } from '../src/runtime'
import type { SourceBundle } from '../../../packages/hyperframes/src/contracts'

const bundle: SourceBundle = { version: 1, assets: [], output: { width: 1080, height: 1080, fps: 30, duration: 10 }, files: { 'index.html': '<html><body>Deadline fixture</body></html>' } }
const started = Date.now()
await assert.rejects(runComposition({ stage: 'validate', bundle }, { deadlineMs: 100 }), /Render deadline exceeded/)
assert(Date.now() - started < 15000)
assert.equal((await readdir('/tmp')).filter(name => name.startsWith('hyperframes-')).length, 0)
for (const pid of (await readdir('/proc')).filter(name => /^\d+$/.test(name))) {
  const command = await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '')
  assert(!command.includes('/tmp/hyperframes-'), 'A renderer child survived the deadline.')
}
console.log('Deadline cleanup passed: no composition temp directories or surviving browser children.')
