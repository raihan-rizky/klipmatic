import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'

const catalogue = JSON.parse(await readFile(new URL('../src/catalogue-data.json', import.meta.url), 'utf8'))
const singleWeight = new Set(['Shrikhand', 'Fredoka One', 'Archivo Black', 'Bebas Neue', 'Instrument Serif'])
const weights = new Map()
for (const starter of catalogue) {
  for (const font of starter.fonts) {
    const set = weights.get(font) ?? new Set(singleWeight.has(font) ? [400] : [400, 700])
    if (font === starter.display) set.add(starter.weight)
    weights.set(font, set)
  }
}
const directory = new URL('../assets/fonts/', import.meta.url)
await mkdir(directory, { recursive: true })
const manifest = []
for (const [family, values] of weights) {
  const slug = family.replace(/[^a-zA-Z0-9]/g, '')
  const query = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family)}:wght@${[...values].sort((a, b) => a - b).join(';')}&display=swap`
  const response = await fetch(query, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36' }, signal: AbortSignal.timeout(30000) })
  if (!response.ok) throw new Error(`Font metadata unavailable: ${family} (${response.status})`)
  const css = await response.text()
  const latin = [...css.matchAll(/\/\* latin \*\/\s*(@font-face\s*\{[^}]+\})/g)].map(match => match[1])
  if (latin.length === 0) throw new Error(`No Latin font subset for ${family}`)
  for (const face of latin) {
    const weight = Number(face.match(/font-weight:\s*(\d+)/)?.[1])
    const url = face.match(/url\((https:[^)]+)\)/)?.[1]
    if (!url || !values.has(weight)) throw new Error(`Invalid font face for ${family}`)
    const downloaded = await fetch(url, { signal: AbortSignal.timeout(30000) })
    if (!downloaded.ok) throw new Error(`Font download failed: ${family}`)
    const bytes = Buffer.from(await downloaded.arrayBuffer())
    if (bytes.length > 1024 * 1024 || bytes.toString('ascii', 0, 4) !== 'wOF2') throw new Error(`Invalid WOFF2 font: ${family}`)
    const name = `${slug}-${weight}.woff2`
    await writeFile(new URL(name, directory), bytes)
    manifest.push({ family, weight, path: `fonts/${name}`, sha256: createHash('sha256').update(bytes).digest('hex'), source: url })
  }
  const licenseRef = family === 'Fredoka One' ? 'be2838a23fd2918408e22b25c54135da76525ff6' : 'main'
  const licenseUrl = `https://raw.githubusercontent.com/google/fonts/${licenseRef}/ofl/${slug.toLowerCase()}/OFL.txt`
  const license = await fetch(licenseUrl, { signal: AbortSignal.timeout(30000) })
  if (!license.ok) throw new Error(`Font license unavailable: ${family}`)
  await writeFile(new URL(`OFL-${slug}.txt`, directory), await license.text())
  for (const item of manifest.filter(item => item.family === family)) item.licenseSource = licenseUrl
  console.log(`Prepared ${family}`)
}
await writeFile(new URL('../assets/fonts.json', import.meta.url), JSON.stringify(manifest, null, 2) + '\n')
console.log(`Prepared ${manifest.length} offline font faces.`)
