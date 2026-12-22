import { readdir, readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runComposition } from '../src/runtime'
import type { SourceBundle } from '../../../packages/hyperframes/src/contracts'

const bundle: SourceBundle = { version: 1, assets: [], output: { width: 1080, height: 1080, fps: 30, duration: 10 }, files: { 'index.html': '<html><body>Deadline fixture</body></html>' } }
const temporary = tmpdir()
const before = new Set(await readdir(temporary))
const started = Date.now()
await assert.rejects(runComposition({ stage: 'validate', bundle }, {
  deadlineMs: 300, executablePath: process.env.HYPERFRAMES_TEST_CHROME,
}), { code: 'RENDER_TIMEOUT' })
const elapsed = Date.now() - started
assert(elapsed < (process.platform === 'win32' ? 48_000 : 15_000))
assert.deepEqual((await readdir(temporary)).filter(name => name.startsWith('hyperframes-') && !before.has(name)), [])
if (process.platform === 'linux') {
  for (const pid of (await readdir('/proc')).filter(name => /^\d+$/.test(name))) {
    const command = await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '')
    const ownProfile = command.split('\0').find(arg => arg.startsWith('--user-data-dir=' + join(temporary, 'hyperframes-')))
    assert(!ownProfile || before.has(ownProfile.slice('--user-data-dir='.length + temporary.length + 1).split('/')[0]!),
      'A renderer child survived the deadline.')
  }
}
console.log(`Deadline cleanup passed in ${elapsed} ms.`)
