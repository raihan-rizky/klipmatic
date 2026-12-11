import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, readdir } from 'node:fs/promises'

const assets = new URL('../assets/', import.meta.url)
const target = new URL('../../../apps/web/public/hyperframes-fonts/', import.meta.url)
const fonts = JSON.parse(await readFile(new URL('fonts.json', assets), 'utf8'))
await mkdir(target, { recursive: true })
for (const font of fonts) {
  const source = new URL(font.path, assets)
  const bytes = await readFile(source)
  if (createHash('sha256').update(bytes).digest('hex') !== font.sha256) throw new Error(`Font checksum failed: ${font.path}`)
  await copyFile(source, new URL(font.path.slice(6), target))
}
for (const name of await readdir(new URL('fonts/', assets))) {
  if (name.endsWith('.txt')) await copyFile(new URL(`fonts/${name}`, assets), new URL(name, target))
}
console.log(`Prepared ${fonts.length} verified offline font faces.`)
