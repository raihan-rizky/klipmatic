// Exercises the production ClipEditor with a loopback fixture API, real video, private-image URLs and WebCodecs.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import puppeteer from 'puppeteer-core'

const web = fileURLToPath(new URL('../', import.meta.url))
const root = path.resolve(web, '../..')
const require = createRequire(import.meta.url)
const vite = createRequire(createRequire(require.resolve('vitest/package.json')).resolve('vite/package.json'))
const { build } = vite('esbuild')
const directory = await mkdtemp(path.join(tmpdir(), 'klipmatic-scene-test-'))
const sourceId = '00000000-0000-4000-8000-000000000011'
const imageId = '00000000-0000-4000-8000-000000000012'
const argument = process.argv.indexOf('--base-url')
const origin = new URL(argument < 0 ? 'http://127.0.0.1:0' : process.argv[argument + 1])
assert.ok(['localhost', '127.0.0.1'].includes(origin.hostname) && origin.protocol === 'http:')
const exec = (cmd, args) => execFileSync(cmd, args, { windowsHide: true, maxBuffer: 12 * 1024 * 1024 })
let browser, server
try {
  const bundler = {
    absWorkingDir: web,
    bundle: true,
    write: false,
    tsconfig: 'tsconfig.json',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  }
  const fixture = await build({
    ...bundler,
    platform: 'node',
    format: 'cjs',
    stdin: {
      resolveDir: web,
      contents: `
    import {makeReadyPayload,makeEditorSpec} from './test/editorFixtures'
    import {createComposition,makeLayer,makeSoundLayer} from '../../packages/hyperframes/src/layers'
    import {DEFAULT_OUTPUT} from '../../packages/hyperframes/src/contracts'
    export const payload=makeReadyPayload()
    payload.clip.editSpec=makeEditorSpec(6);payload.clip.editSpec.captions.enabled=false;payload.clip.durationSec=6;payload.assets[0].duration=6
    const doc=createComposition({...DEFAULT_OUTPUT,duration:10})
    doc.groups=[{id:'intro',name:'Opening',scene:true,styleId:'intro',presentation:'grouped',start:30,end:90,x:0,y:0,scale:1,opacity:1,hidden:false}]
    doc.layers=[{...makeLayer('background','background',0,300),color:'#116e44'},
      {...makeLayer('image','logo',30,90),groupId:'intro',assetId:'${imageId}',x:.7,y:.1,width:.2,height:.1},
      {...makeLayer('text','title',30,90),name:'Headline',text:'Original opener',color:'#ffffff',x:.1,y:.35,width:.75,height:.2},
      {...makeSoundLayer('cue','builtin:sfx:click',45,300,30),name:'Opening click'}]
    export const pin={sourceId:'${sourceId}',document:doc,inFrame:30,outFrame:90,images:{'${imageId}':'/api/clips/clip-1/scene-sources/${sourceId}/images/${imageId}'}}
  `,
    },
  })
  const fixturePath = path.join(directory, 'fixture.cjs')
  await writeFile(fixturePath, fixture.outputFiles[0].contents)
  const { payload, pin } = require(fixturePath)
  const client = await build({
    ...bundler,
    outdir: directory,
    entryNames: 'editor',
    loader: { '.woff2': 'empty' },
    stdin: {
      resolveDir: web,
      loader: 'tsx',
      contents: `import {createRoot} from 'react-dom/client';import {ClipEditor} from './components/ClipEditor';createRoot(document.querySelector('main')).render(<ClipEditor clipId="clip-1" ownerId="local-owner"/>);`,
    },
  })
  const js = client.outputFiles.find((f) => f.path.endsWith('.js')).contents
  const css = client.outputFiles.find((f) => f.path.endsWith('.css'))?.text ?? ''
  const postcss = createRequire(require.resolve('@tailwindcss/postcss'))('postcss')
  const globalCSS = await postcss([require('@tailwindcss/postcss')({ base: web })]).process(
    await readFile(path.join(web, 'app/globals.css'), 'utf8'),
    { from: path.join(web, 'app/globals.css') },
  )
  const movie = path.join(directory, 'footage.mp4')
  exec('ffmpeg', [
    '-loglevel',
    'error',
    '-stream_loop',
    '-1',
    '-i',
    path.join(root, 'apps/downloader/scripts/fixtures/browser-smoke.mp4'),
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=100:sample_rate=48000',
    '-t',
    '6',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-af',
    'volume=0.05',
    '-c:a',
    'aac',
    movie,
  ])
  const footage = await readFile(movie)
  const files = new Map([
    ['/editor.js', ['text/javascript', js]],
    ['/editor.css', ['text/css', globalCSS.css + '\n' + css]],
    ['/api/clips/clip-1/segment', ['video/mp4', footage]],
    [
      pin.images[imageId],
      [
        'image/png',
        exec('ffmpeg', [
          '-loglevel',
          'error',
          '-f',
          'lavfi',
          '-i',
          'color=orange:s=32x32',
          '-frames:v',
          '1',
          '-f',
          'image2pipe',
          '-vcodec',
          'png',
          'pipe:1',
        ]),
      ],
    ],
    ['/presets/sfx/click.wav', ['audio/wav', await readFile(path.join(web, 'public/presets/sfx/click.wav'))]],
  ])
  for (const font of await readdir(path.join(root, 'packages/hyperframes/assets/fonts'))) {
    if (font.startsWith('Inter-'))
      files.set('/hyperframes-fonts/' + font, [
        'font/woff2',
        await readFile(path.join(root, 'packages/hyperframes/assets/fonts', font)),
      ])
  }
  const imageRequests = []
  server = createServer(async (req, res) => {
    const url = req.url,
      json = (data, status = 200) => {
        res.writeHead(status, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(data))
      }
    if (url === '/clips/clip-1') {
      res.setHeader('Content-Type', 'text/html')
      res.end(
        '<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/editor.css"><main></main><script src="/editor.js"></script>',
      )
      return
    }
    if (files.has(url)) {
      const [mime, data] = files.get(url)
      if (url === pin.images[imageId]) imageRequests.push(url)
      res.setHeader('Content-Type', mime)
      res.end(data)
      return
    }
    if (url === '/api/clips/clip-1' && req.method === 'PATCH') {
      let raw = ''
      for await (const chunk of req) raw += chunk
      const b = JSON.parse(raw)
      if (b.editSpec) {
        if (b.expectedVersion !== payload.clip.editVersion) return json({ error: { message: 'Conflict' } }, 409)
        payload.clip.editVersion++
        payload.clip.editSpec = b.editSpec
      }
      if (b.renderStatus) payload.clip.renderStatus = b.renderStatus
      return json({
        editSpec: payload.clip.editSpec,
        editVersion: payload.clip.editVersion,
        renderStatus: payload.clip.renderStatus,
      })
    }
    if (url === '/api/clips/clip-1') return json(payload)
    if (url === '/api/clips/clip-1/scene-sources')
      return json(
        req.method === 'POST'
          ? pin
          : {
              sources: [
                { kind: 'revision', id: sourceId, title: 'Opener', groups: [{ id: 'intro', name: 'Opening' }] },
              ],
            },
      )
    if (url?.includes('/assets')) return json({ assets: [] })
    json({}, 404)
  })
  await new Promise((resolve, reject) =>
    server.once('error', reject).listen(Number(origin.port), origin.hostname, resolve),
  )
  const url = 'http://' + origin.hostname + ':' + server.address().port + '/clips/clip-1'
  browser = await puppeteer.launch({
    executablePath:
      process.env.BROWSER_EXECUTABLE ??
      (process.platform === 'win32'
        ? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
        : '/usr/bin/chromium'),
    headless: true,
    pipe: true,
    defaultViewport: { width: 1440, height: 1000 },
    args: ['--autoplay-policy=no-user-gesture-required'],
  })
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.evaluateOnNewDocument(() => {
    const click = HTMLAnchorElement.prototype.click
    HTMLAnchorElement.prototype.click = function () {
      if (this.download && this.href.startsWith('blob:')) {
        window.sceneDownload = fetch(this.href).then((r) => r.blob())
        return
      }
      click.call(this)
    }
  })
  await page.goto(url)
  await page.waitForSelector('[aria-label="Posisi playhead"]', { timeout: 15000 }).catch(async (cause) => {
    throw Error(errors.join('\n') || (await page.$eval('body', (b) => b.innerText)).slice(0, 300), { cause })
  })
  const button = async (name) => {
    const handle = await page.waitForFunction(
      (name) =>
        [...document.querySelectorAll('button')].find(
          (b) => b.textContent.trim() === name && b.offsetWidth && !b.disabled,
        ),
      { timeout: 12000 },
      name,
    )
    await handle.asElement().click()
    await handle.dispose()
  }
  const range = async (label, n) => {
    await page.$eval(
      '[aria-label="' + label + '"]',
      (el, v) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(v))
        el.dispatchEvent(new Event('input', { bubbles: true }))
        el.dispatchEvent(new Event('change', { bubbles: true }))
      },
      n,
    )
  }
  const seek = async (t) => {
    await range('Posisi playhead', t)
    await page.waitForFunction(
      (t) => Math.abs(Number(document.querySelector('[aria-label="Posisi playhead"]').value) - t) < 0.01,
      {},
      t,
    )
    await page.evaluate(() => new Promise((r) => setTimeout(r, 130)))
  }
  const insert = async (t) => {
    await seek(t)
    await button('Add generated scene')
    await page.waitForSelector('[aria-label="Generated scenes"] select')
    await page.select('[aria-label="Generated scenes"] select', '1')
    await button('Insert at playhead')
    await page.waitForSelector('[aria-label="Generated scenes"] select', { hidden: true })
  }
  const saved = async (predicate) => {
    const until = Date.now() + 12000
    while (!predicate(payload.clip.editSpec)) {
      if (Date.now() > until)
        throw Error(
          'Expected parent edit was not saved. ' +
            JSON.stringify({
              errors,
              documents: Object.values(payload.clip.editSpec.timeline.scenePlacements ?? {}).map((p) =>
                p.document.layers.map((l) => l.text ?? l.start),
              ),
              ui: (await page.$eval('body', (b) => b.innerText)).slice(-1650),
            }),
        )
      await new Promise((r) => setTimeout(r, 80))
    }
  }
  const visuals = (s) => s.timeline.tracks.find((t) => t.id === 'media-visuals')?.clips ?? []
  await insert(1)
  await insert(3.5)
  await saved((s) => visuals(s).length === 2)
  const [first, second] = visuals(payload.clip.editSpec)
  await range('Trim awal Media visual', 1.2)
  await saved((s) => Math.abs(visuals(s)[0].sourceIn - 1.2) < 0.0001)
  await seek(1.5)
  await page.$eval('[data-timeline-clip="' + first.id + '"]', (el) =>
    el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })),
  )
  await page.waitForSelector('[aria-label="Scene layers"]')
  assert.equal(await page.$eval('[aria-label="Posisi playhead"]', (el) => Number(el.value)), 1.5)
  await page.$eval('[data-layer-id="title"] [data-select-layer]', (el) => el.click())
  const field = await page.waitForSelector('textarea[maxlength="1200"]')
  await field.focus()
  await page.keyboard.down('Control')
  await page.keyboard.press('a')
  await page.keyboard.up('Control')
  await page.keyboard.type('Edited opener')
  await page.keyboard.press('Tab')
  await saved((s) =>
    s.timeline.scenePlacements?.[first.assetId].document.layers.some((l) => l.text === 'Edited opener'),
  )
  const handle = await page.waitForSelector('[aria-label="Resize southeast"]')
  const corner = await handle.boundingBox()
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2)
  await page.mouse.down()
  await page.mouse.move(corner.x + corner.width / 2 + 10, corner.y + corner.height / 2 + 5, { steps: 4 })
  await page.mouse.up()
  await saved(
    (s) => s.timeline.scenePlacements[first.assetId].document.layers.find((l) => l.kind === 'text').width > 0.75,
  )
  assert.equal(
    payload.clip.editSpec.timeline.scenePlacements[second.assetId].document.layers.find((l) => l.kind === 'text')
      .text,
    'Original opener',
  )
  await page.$eval('[data-layer-id="cue"] [data-select-layer]', (el) => el.click())
  await page.evaluate(() => {
    const el = [...document.querySelectorAll('label')]
      .find((el) => el.textContent.includes('Move to (frame)'))
      .querySelector('input')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '51')
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.focus()
    el.blur()
  })
  await saved(
    (s) => s.timeline.scenePlacements[first.assetId].document.layers.find((l) => l.kind === 'sound').start === 51,
  )
  await button('Done')
  await page.waitForSelector('[aria-label="Scene layers"]', { hidden: true })
  await page.keyboard.down('Control')
  await page.keyboard.press('z')
  await page.keyboard.up('Control')
  await saved(
    (s) => s.timeline.scenePlacements[first.assetId].document.layers.find((l) => l.kind === 'sound').start === 45,
  )
  await page.keyboard.down('Control')
  await page.keyboard.down('Shift')
  await page.keyboard.press('z')
  await page.keyboard.up('Shift')
  await page.keyboard.up('Control')
  await saved(
    (s) => s.timeline.scenePlacements[first.assetId].document.layers.find((l) => l.kind === 'sound').start === 51,
  )
  await page.reload()
  await page.waitForSelector('[data-timeline-clip="' + first.id + '"]')
  const preview = []
  for (const t of [29 / 30, 1]) {
    await seek(t)
    preview.push(
      await page.$eval('[aria-label="Video preview"] canvas', (el) =>
        Array.from(el.getContext('2d').getImageData(el.width >> 1, el.height >> 1, 1, 1).data).slice(0, 3),
      ),
    )
  }
  await page.click('[aria-label="Putar preview"]')
  await page.waitForFunction(() => Number(document.querySelector('[aria-label="Posisi playhead"]').value) > 1.85)
  await page.click('[aria-label="Jeda preview"]')
  await button('Ekspor MP4')
  const until = Date.now() + 120000
  while (payload.clip.renderStatus !== 'done') {
    if (payload.clip.renderStatus === 'failed' || Date.now() > until)
      throw Error('Export failed: ' + (await page.$eval('body', (b) => b.innerText.slice(-1500))))
    await new Promise((r) => setTimeout(r, 150))
  }
  const out = path.join(directory, 'edited.mp4')
  await page.waitForFunction(() => !!window.sceneDownload)
  const bytes = await page.evaluate(async () =>
    Array.from(new Uint8Array(await (await window.sceneDownload).arrayBuffer())),
  )
  await writeFile(out, Buffer.from(bytes))
  const { width, height } = payload.clip.editSpec.output
  const pixels = exec('ffmpeg', [
    '-loglevel',
    'error',
    '-i',
    out,
    '-vf',
    `select=between(n\\,29\\,30),crop=2:2:${width >> 1}:${height >> 1}`,
    '-fps_mode',
    'passthrough',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    'pipe:1',
  ])
  assert.equal(pixels.length, 24)
  for (const [index, rgb] of preview.entries())
    assert.ok(
      rgb.every((n, k) => Math.abs(n - pixels[index * 12 + k]) <= 12),
      'Boundary frame ' + index + ' differs from preview',
    )
  const pcm = exec('ffmpeg', [
    '-loglevel',
    'error',
    '-i',
    out,
    '-vn',
    '-af',
    'highpass=f=800',
    '-ac',
    '1',
    '-ar',
    '8000',
    '-f',
    'f32le',
    'pipe:1',
  ])
  const onsets = []
  let last = -10
  for (let i = 0; i + 4 <= pcm.length; i += 4) {
    const t = i / 32000
    if (Math.abs(pcm.readFloatLE(i)) > 0.012) {
      if (t - last > 0.1) onsets.push(t)
      last = t
    }
  }
  assert.equal(onsets.length, 2)
  assert.ok(Math.abs(onsets[0] - 1.5) < 0.07 && Math.abs(onsets[1] - 4) < 0.07, 'Unexpected cue onsets ' + onsets)
  assert.ok(imageRequests.length > 0)
  assert.deepEqual(errors, [])
  console.log(
    'Verified two independent placements, parent undo/redo and reload, parent playback, decoded MP4 boundary frames and cue onsets',
    onsets,
  )
} finally {
  await browser?.close()
  if (server) await new Promise((resolve) => server.close(resolve))
  if (
    path.dirname(directory) === path.resolve(tmpdir()) &&
    path.basename(directory).startsWith('klipmatic-scene-test-')
  ) {
    await rm(directory, { recursive: true, force: true })
  }
}
