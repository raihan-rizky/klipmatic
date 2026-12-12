import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import fonts from '../../../packages/hyperframes/assets/fonts.json'

const require = createRequire(import.meta.url)
export { RUNTIME_VERSION } from '../../../packages/hyperframes/src/runtimeIdentity'

async function addFonts(files: Map<string, Buffer>): Promise<Map<string, Buffer>> {
  const directory = process.env.HYPERFRAMES_FONT_DIR ?? join(dirname(require.resolve('@klipmatic/hyperframes/fonts.json')), 'fonts')
  for (const font of fonts) {
    const bytes = await readFile(join(directory, font.path.slice('fonts/'.length)))
    if (createHash('sha256').update(bytes).digest('hex') !== font.sha256) throw new Error('Bundled font integrity check failed.')
    files.set(font.path, bytes)
  }
  return files
}

export async function trustedFiles(): Promise<Map<string, Buffer>> {
  if (process.env.HYPERFRAMES_VENDOR_DIR) {
    const vendor = process.env.HYPERFRAMES_VENDOR_DIR
    const result = new Map<string, Buffer>()
    for (const name of ['hyperframes.js', 'player.js', 'gsap.js']) result.set(`runtime/${name}`, await readFile(join(vendor, name)))
    return addFonts(result)
  }
  const hyperframes = dirname(require.resolve('hyperframes/package.json'))
  const player = dirname(require.resolve('@hyperframes/player'))
  const files = new Map<string, Buffer>()
  for (const [name, path] of [
    ['runtime/hyperframes.js', join(hyperframes, 'dist/hyperframe.runtime.iife.js')],
    ['runtime/player.js', join(player, 'hyperframes-player.global.js')],
    ['runtime/gsap.js', join(hyperframes, 'dist/vendor/npm/gsap@3.14.2/dist/gsap.min.js')],
  ]) files.set(name!, await readFile(path!))
  return addFonts(files)
}

export function withRuntime(html: string, prefix: string): string {
  const faces = fonts.map(font => `@font-face{font-family:"${font.family}";font-style:normal;font-weight:${font.weight};font-display:block;src:url("${prefix}${font.path}") format("woff2")}`).join('')
  const head = `<style>${faces}</style><script src="${prefix}runtime/gsap.js"></script>`
  const tail = `<script src="${prefix}runtime/hyperframes.js"></script>`
  const source = /<head[\s>]/i.test(html) ? html.replace(/(<head[^>]*>)/i, `$1${head}`) : head + html
  return /<\/body>/i.test(source) ? source.replace(/<\/body>/i, tail + '</body>') : source + tail
}
