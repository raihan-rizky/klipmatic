import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, extname } from 'node:path'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { once } from 'node:events'
import puppeteer, { type Browser, type Page } from 'puppeteer-core'
import type { RenderRequest, RenderResult, RenderProbe } from '@klipmatic/hyperframes'
import { verifyBundle, bundleHash, sha256 } from '../../../packages/hyperframes/src/server'
import { createResourcePolicy } from './resourcePolicy'
import { validateRenderProbe } from './probe'
import { trustedFiles, withRuntime } from './trusted'

export interface RuntimeOptions {
  executablePath?: string
  ffmpegPath?: string
  ffprobePath?: string
  deadlineMs?: number
  signal?: AbortSignal
  diagnostic?: (event: string, detail: string) => void
}

export class CompositionError extends Error {
  readonly code = 'COMPOSITION_INVALID'
}
export class RenderDeadlineError extends Error {
  readonly code = 'RENDER_TIMEOUT'
}

export class RenderCleanupTimeout extends Error {
  readonly code = 'RENDER_CLEANUP_TIMEOUT'
}

const execute = promisify(execFile)
const protocolTimeoutMs = 30_000
const windows = process.platform === 'win32'
const childEnv = { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8' }

function browserEnvironment(directory: string): Record<string, string> {
  if (!windows) return { ...childEnv, HOME: directory }
  const systemRoot = process.env.SystemRoot
  if (!systemRoot) throw new Error('Windows Chromium requires SystemRoot.')
  return { SystemRoot: systemRoot, WINDIR: systemRoot, PATH: join(systemRoot, 'System32'),
    LANG: childEnv.LANG, HOME: directory, TEMP: directory, TMP: directory }
}
const mime: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }

async function seek(page: Page, time: number): Promise<Buffer> {
  await page.evaluate(t => (document.querySelector('hyperframes-player') as any).seek(t), time)
  const element = await page.evaluateHandle(() => (document.querySelector('hyperframes-player') as any).iframeElement)
  const frame = await (element.asElement() as any)?.contentFrame()
  await element.dispose()
  if (!frame) throw new CompositionError('Composition frame did not load.')
  await frame.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  return Buffer.from(await page.screenshot({ type: 'png' }))
}

export async function runComposition(request: RenderRequest, options: RuntimeOptions = {}): Promise<RenderResult> {
  options.signal?.throwIfAborted()
  if (!['validate', 'render'].includes(request.stage)) throw new CompositionError('Unknown rendering stage.')
  const bundle = verifyBundle(request.bundle)
  const files = await trustedFiles()
  options.signal?.throwIfAborted()
  const dir = await mkdtemp(join(tmpdir(), 'hyperframes-'))
  const prefix = `/bundle/${randomUUID()}/`
  for (const [path, content] of Object.entries(bundle.files)) files.set(path, Buffer.from(path.endsWith('.html') ? withRuntime(content, prefix) : content))
  for (const asset of bundle.assets) files.set(asset.path, Buffer.from(asset.base64, 'base64'))
  files.set('_driver.html', Buffer.from(`<!doctype html><html><head><style>html,body{margin:0;padding:0;overflow:hidden;background:#000}hyperframes-player{display:block;width:${bundle.output.width}px;height:${bundle.output.height}px}</style><script src="runtime/player.js"></script></head><body><hyperframes-player src="index.html" sandbox-origin audio-locked muted width="${bundle.output.width}" height="${bundle.output.height}" assets-loading-ui="none"></hyperframes-player></body></html>`))
  let origin = ''
  let allow = (_url: string) => false
  const failures = new Set<string>()
  const fail = (message: string) => { if (failures.size < 8) failures.add(message.slice(0, 300)) }
  const server = createServer((req, res) => {
    const url = origin + req.url
    if (req.method !== 'GET' || !allow(url)) { res.writeHead(404); res.end(); return }
    const path = req.url!.slice(prefix.length)
    const bytes = files.get(path)!
    const scope = origin + prefix
    const csp = `default-src 'none'; script-src ${scope} 'unsafe-inline'; style-src ${scope} 'unsafe-inline'; img-src ${scope}; font-src ${scope}; connect-src ${scope}; frame-src ${scope}; object-src 'none'; base-uri 'none'; form-action 'none'`
    res.writeHead(200, { 'Content-Type': mime[extname(path)] ?? 'application/octet-stream', 'Content-Length': bytes.length, 'Content-Security-Policy': csp + (path.endsWith('.html') && path !== '_driver.html' ? '; sandbox allow-scripts' : ''), 'Access-Control-Allow-Origin': '*', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' })
    res.end(bytes)
  })
  let launching: Promise<Browser> | undefined
  let encoder: ReturnType<typeof spawn> | undefined
  let deadline: ReturnType<typeof setTimeout> | undefined
  const abort = new AbortController()
  // Cancelling a Windows launch can leave Chrome's CDP handshake pending.
  // Let it settle first and close the browser over CDP during cleanup.
  const browserAbort = windows ? new AbortController() : abort
  const cancel = (reason: unknown) => {
    abort.abort(reason)
    encoder?.kill('SIGKILL')
  }
  const cancelExternal = () => cancel(options.signal?.reason)
  options.signal?.addEventListener('abort', cancelExternal, { once: true })
  let running: Promise<RenderResult> | undefined
  try {
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
    options.signal?.throwIfAborted()
    origin = `http://127.0.0.1:${(server.address() as {port: number}).port}`
    allow = createResourcePolicy(origin, prefix, new Set(files.keys()))
    const work = async (): Promise<RenderResult> => {
      launching = puppeteer.launch({ executablePath: options.executablePath ?? '/usr/bin/chromium',
        headless: true, userDataDir: join(dir, 'profile'), env: browserEnvironment(dir),
        pipe: windows, signal: browserAbort.signal, protocolTimeout: protocolTimeoutMs,
        args: ['--disable-dev-shm-usage', '--disable-background-networking', '--disable-component-update',
          '--disable-sync', '--disable-extensions', '--no-first-run', '--force-color-profile=srgb',
          '--disable-features=Translate,MediaRouter'] })
      const browser = await launching
      abort.signal.throwIfAborted()
      const page = await browser.newPage()
      await page.setViewport({ width: bundle.output.width, height: bundle.output.height, deviceScaleFactor: 1 })
      await page.setRequestInterception(true)
      page.on('request', req => {
        options.diagnostic?.('request', req.url())
        if (allow(req.url())) void req.continue()
        else { fail('A composition requested a resource outside its bundle.'); void req.abort('blockedbyclient') }
      })
      page.on('pageerror', () => fail('A composition script raised an error.'))
      page.on('console', message => { options.diagnostic?.('console', message.text()); if (message.type() === 'error') fail(message.text()) })
      page.on('requestfailed', request => options.diagnostic?.('requestfailed', request.url() + ' ' + request.failure()?.errorText))
      page.on('popup', popup => { fail('Popups are not permitted.'); void popup?.close() })
      page.on('response', response => { if (response.status() >= 400) fail('A composition resource is missing.') })
      const session = await page.createCDPSession()
      await session.send('Browser.setDownloadBehavior', { behavior: 'deny' })
      await page.goto(origin + prefix + '_driver.html', { waitUntil: 'domcontentloaded', timeout: 30_000 })
      await page.waitForFunction(() => { const player = document.querySelector('hyperframes-player') as any; return player?.ready && player?.painted }, { timeout: 25_000 })
      const metadata = await page.evaluate(() => { const p = document.querySelector('hyperframes-player') as any; return { duration: p.duration, width: p.compositionWidth, height: p.compositionHeight, scenes: p.scenes as {start:number;duration:number}[] } })
      if (metadata.width !== bundle.output.width || metadata.height !== bundle.output.height || Math.abs(metadata.duration - bundle.output.duration) > 0.034) throw new CompositionError('Composition dimensions or duration do not match the request.')
      if (metadata.scenes.length > 8) throw new CompositionError('A composition can contain at most eight scenes.')
      const frameHandle = await page.evaluateHandle(() => (document.querySelector('hyperframes-player') as any).iframeElement)
      const frame = await (frameHandle.asElement() as any).contentFrame()
      await frameHandle.dispose()
      const resourcesReady = await frame.evaluate(async () => { await document.fonts.ready; return Array.from(document.images).every(image => image.complete && image.naturalWidth > 0 && image.naturalWidth <= 8192 && image.naturalHeight <= 8192) })
      if (!resourcesReady) throw new CompositionError('An image failed to decode or exceeds the dimension limit.')
      const sampleTimes = [...new Set([0, bundle.output.duration / 4, bundle.output.duration / 2, bundle.output.duration - 1 / 30, ...metadata.scenes.flatMap(scene => [scene.start, scene.start + scene.duration / 2, scene.start + scene.duration - 1 / 30])])].filter(time => Number.isFinite(time) && time >= 0 && time < bundle.output.duration).sort((a, b) => a - b)
      const samples: Buffer[] = []
      const palette = new Set<string>()
      const fontFamilies = new Set<string>()
      for (const time of sampleTimes) {
        samples.push(await seek(page, time))
        const style = await frame.evaluate(() => {
          const palette = new Set<string>()
          const fontFamilies = new Set<string>()
          for (const element of Array.from(document.querySelectorAll('*')).slice(0, 5000)) {
            const css = getComputedStyle(element)
            if (css.display === 'none' || css.visibility === 'hidden') continue
            for (const color of [css.color, css.backgroundColor, css.borderTopColor]) {
              if (color && color !== 'rgba(0, 0, 0, 0)' && palette.size < 64) palette.add(color)
            }
            if (element.textContent?.trim() && css.fontFamily && fontFamilies.size < 16) fontFamilies.add(css.fontFamily.slice(0, 256))
          }
          return { palette: [...palette], fontFamilies: [...fontFamilies] }
        })
        for (const value of style.palette) if (palette.size < 64) palette.add(value)
        for (const value of style.fontFamilies) if (fontFamilies.size < 16) fontFamilies.add(value)
      }
      for (let i = 0; i < sampleTimes.length; i++) {
        if (sha256(await seek(page, sampleTimes[i]!)) !== sha256(samples[i]!)) throw new CompositionError('Animation must produce the same frame when seeking again.')
      }
      if (failures.size) throw new CompositionError([...failures].join(' '))
      const result: RenderResult = { sourceHash: bundleHash(bundle), resolvedStyle: { palette: [...palette], fontFamilies: [...fontFamilies] }, poster: { base64: samples[1]!.toString('base64'), mimeType: 'image/png' } }
      if (request.stage === 'validate') return result
      const output = join(dir, 'video.mp4')
      encoder = spawn(options.ffmpegPath ?? 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', '30', '-vcodec', 'png', '-i', 'pipe:0', '-an', '-c:v', 'libx264', '-threads', '2', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-frames:v', String(bundle.output.duration * 30), '-y', output], { env: childEnv, stdio: ['pipe', 'ignore', 'pipe'] })
      let encodingError = ''
      encoder.stderr!.on('data', bytes => { encodingError = (encodingError + bytes.toString()).slice(-2000) })
      const completed = new Promise<void>((resolve, reject) => { encoder!.once('error', reject); encoder!.once('close', code => code === 0 ? resolve() : reject(new Error('Video encoding failed: ' + encodingError))) })
      void completed.catch(() => {})
      encoder.stdin!.on('error', () => {})
      for (let index = 0; index < bundle.output.duration * 30; index++) {
        if (encoder.exitCode !== null) await completed
        const png = await seek(page, index / 30)
        if (!encoder.stdin!.write(png)) await Promise.race([once(encoder.stdin!, 'drain'), completed.then(() => { throw new Error('Encoder closed early.') })])
      }
      encoder.stdin!.end()
      await completed
      if (failures.size) throw new CompositionError([...failures].join(' '))
      if ((await stat(output)).size > 100 * 1024 * 1024) throw new Error('Video exceeds the render size limit.')
      const { stdout } = await execute(options.ffprobePath ?? 'ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', output], { env: childEnv, signal: abort.signal, timeout: 15_000, maxBuffer: 1024 * 1024 })
      const inspected = JSON.parse(stdout)
      const videoStream = inspected.streams.find((stream: any) => stream.codec_type === 'video')
      const rate = String(videoStream?.avg_frame_rate).split('/').map(Number)
      const probe: RenderProbe = { width: videoStream?.width, height: videoStream?.height, fps: rate[0]! / rate[1]!, duration: Number(inspected.format.duration), codec: videoStream?.codec_name, pixelFormat: videoStream?.pix_fmt, hasAudio: inspected.streams.some((stream: any) => stream.codec_type === 'audio') }
      validateRenderProbe(probe, bundle.output)
      const video = await readFile(output, { signal: abort.signal })
      return { ...result, probe, video: { base64: video.toString('base64'), sha256: sha256(video), bytes: video.length, mimeType: 'video/mp4' } }
    }
    const interrupted = new Promise<never>((_, reject) => {
      abort.signal.addEventListener('abort', () => reject(abort.signal.reason), { once: true })
      deadline = setTimeout(() => cancel(new RenderDeadlineError('Render deadline exceeded.')), options.deadlineMs ?? 600_000)
    })
    running = work()
    return await Promise.race([running, interrupted])
  } finally {
    if (deadline) clearTimeout(deadline)
    options.signal?.removeEventListener('abort', cancelExternal)
    encoder?.kill('SIGKILL')
    const closed = new Promise<void>(resolve => server.close(() => resolve()))
    server.closeAllConnections()
    const closeBrowser = launching?.then(async browser => {
      try {
        await browser.close()
      } catch (error) {
        const child = browser.process()
        if (!child) throw error
        if (child.exitCode !== null || child.signalCode !== null) return
        const exited = once(child, 'exit')
        child.kill('SIGKILL')
        await exited
      }
    }, () => {})
    const cleanup = async () => {
      await Promise.all([running?.catch(() => {}), closeBrowser, closed])
      await rm(dir, { recursive: true, force: true, maxRetries: 3 })
    }
    let cleanupTimer: ReturnType<typeof setTimeout> | undefined
    // Windows Chrome can take one CDP timeout to release its profile.
    const cleanupMs = 14_000 + (windows ? protocolTimeoutMs : 0)
    try {
      await Promise.race([cleanup(), new Promise<never>((_, reject) => {
        cleanupTimer = setTimeout(() => {
          const error = new RenderCleanupTimeout('Renderer cleanup did not finish.')
          reject(error)
          browserAbort.abort(error)
        }, cleanupMs)
      })])
    } finally { clearTimeout(cleanupTimer) }
  }
}
