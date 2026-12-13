import { copyFile, mkdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)
const packageFile = require.resolve('hyperframes/package.json')
const metadata = JSON.parse(await readFile(packageFile, 'utf8'))
if (metadata.version !== '0.10.35') throw new Error('Unexpected HyperFrames clip runtime version.')

const source = dirname(packageFile)
const target = new URL('../../../apps/web/public/hyperframes-clip-runtime/', import.meta.url)
await mkdir(target, { recursive: true })
await Promise.all([
  copyFile(join(source, 'dist/hyperframe.runtime.iife.js'), new URL('hyperframes.js', target)),
  copyFile(join(source, 'dist/vendor/npm/gsap@3.14.2/dist/gsap.min.js'), new URL('gsap.js', target)),
  copyFile(new URL('../assets/clip-styles/LICENSE', import.meta.url), new URL('LICENSE', target)),
  copyFile(new URL('../assets/clip-styles/SOURCES.md', import.meta.url), new URL('SOURCES.md', target)),
])
