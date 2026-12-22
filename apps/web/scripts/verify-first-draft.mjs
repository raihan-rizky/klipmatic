// Run with --document <worker JSON> or explicitly --live <origin>, and --output-dir <private evidence directory>.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import puppeteer from 'puppeteer-core'
import { inspectMedia } from './first-draft-media.mjs'

const scripts = path.dirname(fileURLToPath(import.meta.url))
const assets = path.resolve(scripts, '../../../packages/hyperframes/assets')
const { values } = parseArgs({ options: {
  document: { type: 'string' }, live: { type: 'string' }, 'output-dir': { type: 'string' },
} })
assert.ok(Boolean(values.document) !== Boolean(values.live) && values['output-dir'],
  'Supply exactly one of --document or --live and a private --output-dir')
const out = path.resolve(values['output-dir'])
const fixtures = JSON.parse(await readFile(path.resolve(scripts, '../../downloader/tests/fixtures/first_drafts.json'), 'utf8'))
const benchmark = fixtures.find(f => f.id === 'kopi-pagi')
await mkdir(out, { recursive: true })

async function servePlayer(temp) {
  const bundle = path.join(temp, 'player.js')
  execFileSync(process.env.BUN_EXECUTABLE || 'bun', ['build', path.join(scripts, 'first-draft-player.mjs'), '--target=browser',
    '--outfile', bundle], { windowsHide: true, stdio: 'pipe' })
  const manifest = JSON.parse(await readFile(path.join(assets, 'fonts.json'), 'utf8'))
  const files = new Map(manifest.map(font => ['/hyperframes-fonts/' + font.path.slice(6), [path.join(assets, font.path), 'font/woff2']]))
  for (const [name, prefix] of [['original-sounds.json', ''], ['kenney-sounds.json', 'kenney/']]) {
    const list = JSON.parse(await readFile(path.join(assets, name), 'utf8'))
    for (const sound of list.sounds || list) {
      const url = '/presets/sfx/' + prefix + sound.file
      files.set(url, [path.join(scripts, '../public', url), 'audio/wav'])
    }
  }
  files.set('/player.js', [bundle, 'text/javascript'])
  const server = createServer(async (request, res) => {
    try {
      if (request.url === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html' })
        res.end('<!doctype html><meta charset="utf-8"><script type="module" src="/player.js"></script>')
        return
      }
      const entry = files.get(request.url)
      if (!entry) { res.writeHead(404).end(); return }
      res.setHeader('Content-Type', entry[1])
      res.end(await readFile(entry[0]))
    } catch { res.writeHead(500).end() }
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  return { origin: 'http://127.0.0.1:' + server.address().port, close: () => new Promise(resolve => server.close(resolve)) }
}

const temp = await mkdtemp(path.join(tmpdir(), 'klipmatic-replay-'))
let browser, server
try {
  const launch = { headless: true, pipe: true, defaultViewport: { width: 360, height: 800 },
    ...(process.env.BROWSER_EXECUTABLE ? { executablePath: process.env.BROWSER_EXECUTABLE } : { channel: 'chrome' }) }
  server = await servePlayer(temp)
  let doc, name, file, guest
  if (values.live) {
    const { downloadFirstGuestDraft } = await import('./first-draft-guest.mjs')
    guest = await downloadFirstGuestDraft(new URL(values.live), out, benchmark.prompt, launch)
    doc = guest.doc
    file = guest.file
    name = 'guest-kopi-pagi'
  } else {
    doc = JSON.parse(await readFile(values.document, 'utf8'))
    name = path.basename(values.document, '.json')
    file = path.join(out, name + '.mp4')
  }
  browser = await puppeteer.launch({ ...launch, userDataDir: path.join(temp, 'profile') })
  const page = await browser.newPage()
  await page.setRequestInterception(true)
  page.on('request', request => new URL(request.url()).origin === server.origin ? request.continue() : request.abort())
  await page.goto(server.origin)
  await page.waitForFunction(() => typeof window.inspectComposition === 'function')
  const { scenes, data } = await page.evaluate((scene, encode) => window.inspectComposition(scene, encode), doc, !guest)
  if (data) await writeFile(file, Buffer.from(data, 'base64'))
  const report = await inspectMedia(file, doc, scenes, guest ? benchmark.id : name, path.join(out, name + '-phone.jpg'))
  Object.assign(report, { evidence: guest ? 'first production guest download' : 'deterministic worker replay' })
  await writeFile(path.join(out, name + '-report.json'), JSON.stringify(report, null, 2))
  if (guest) {
    const { verifyEditedGuestCopy } = await import('./first-draft-guest.mjs')
    const copy = await verifyEditedGuestCopy(new URL(values.live), out, doc, launch)
    const copied = await page.evaluate(scene => window.inspectComposition(scene, false), copy.doc)
    const proof = await inspectMedia(copy.file, copy.doc, copied.scenes, 'manual-copy', path.join(out, 'guest-edited-phone.jpg'))
    assert.notEqual(proof.sha256, report.sha256)
    await writeFile(path.join(out, 'guest-edited-report.json'), JSON.stringify(proof, null, 2))
  }
  console.log(JSON.stringify({ name, frames: report.frames, bytes: report.bytes,
    titles: report.titles.map(title => [title.text, title.ink[0].width]), pops: report.pops }))
} finally {
  await browser?.close()
  await server?.close()
  await rm(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 })
}
