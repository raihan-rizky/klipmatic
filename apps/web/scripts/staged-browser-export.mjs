import { createHash, randomUUID } from 'node:crypto'
import { createServerClient } from '@supabase/ssr'
import { BufferSource, Input, MP4 } from 'mediabunny'
import puppeteer from 'puppeteer-core'
import { stageLoopbackProxy } from './stage-loopback-proxy.mjs'

async function signUp(origin) {
  const jar = new Map()
  const auth = createServerClient(origin.origin, process.env.SUPABASE_ANON_KEY, {
    cookieOptions: { name: 'klipmatic-auth' },
    cookies: {
      getAll: () => [...jar.values()],
      setAll: cookies => cookies.forEach(({ name, value }) => jar.set(name, { name, value })),
    },
  })
  const { data, error } = await auth.auth.signUp({ email: `${randomUUID()}@klipmatic.test`, password: randomUUID() })
  if (error || !data.session) throw new Error('Could not sign into the isolated browser fixture.')
  return [...jar.values()]
}

export async function exerciseEditor(browser, origin, cookies, otherCookies) {
  const page = await browser.newPage()
  await page.browserContext().setCookie(...cookies.map(cookie => ({ ...cookie, url: origin.origin })))
  await page.goto(`${origin.origin}/editor`, { waitUntil: 'domcontentloaded' })
  if (!await page.evaluate(() => isSecureContext && 'VideoEncoder' in globalThis)) throw new Error('Staging Chrome cannot encode in this origin.')
  const fixture = await page.evaluate(async () => {
    const root = '/api/hyperframes/projects'
    const send = async (path, method, input) => {
      const response = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) })
      if (!response.ok) throw new Error(`Browser fixture ${method} ${path} failed with HTTP ${response.status}.`)
      return response.json()
    }
    const { projectId } = await send(root, 'POST', { requestKey: crypto.randomUUID() })
    const draft = { prompt: '', starterId: null, output: { width: 1080, height: 1920, fps: 30, duration: 10 }, assetIds: [], baseRevisionId: null }
    const { revisionId } = await send(`${root}/${projectId}/layers`, 'POST', { draft, requestKey: crypto.randomUUID() })
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 64
    const context = canvas.getContext('2d')
    context.fillStyle = '#4d8f99'
    context.fillRect(0, 0, 64, 64)
    const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
    const path = `/api/projects/${projectId}/assets`
    const { asset, upload } = await send(path, 'POST', { name: 'Fixture.png', bytes: png.size, mediaType: 'image', mimeType: png.type })
    if (!(await fetch(upload.url, { method: upload.method, headers: upload.headers, body: png })).ok) throw new Error('The staging image upload failed.')
    await send(`${path}/${asset.id}/complete`, 'POST', {})
    return { projectId, revisionId, assetId: asset.id }
  })
  await page.waitForFunction(async ({ projectId, assetId }) => {
    const response = await fetch(`/api/projects/${projectId}/assets`)
    if (!response.ok) return false
    const asset = (await response.json()).assets?.find(item => item.id === assetId)
    if (asset?.status === 'failed') throw new Error('The staging image probe failed.')
    return asset?.status === 'ready'
  }, { timeout: 60_000, polling: 750 }, fixture)
  await page.evaluate(async ({ projectId, revisionId, assetId }) => {
    const path = `/api/hyperframes/projects/${projectId}/revisions/${revisionId}/layers`
    const send = async (url, method, input) => {
      const response = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) })
      if (!response.ok) throw new Error(`Browser fixture ${method} ${url} failed with HTTP ${response.status}.`)
      return response.json()
    }
    await send(path + '/assets', 'POST', { assetId })
    const title = { id: 'title', name: 'Release smoke', kind: 'text', start: 0, end: 300, x: .15, y: .4, width: .7,
      height: .3, hidden: false, groupId: null, opacity: 1, text: 'Browser export', font: 'Inter', weight: 700, size: .07, color: '#ecf8db', align: 'center' }
    const image = { ...title, id: 'image', name: 'Release image', kind: 'image', assetId, fit: 'cover', start: 30, x: .15, y: .14, height: .23 }
    const effect = { ...title, id: 'rise', name: 'Rise', kind: 'effect', effect: 'rise', targetId: 'title', intensity: .8, end: 45 }
    await send(path, 'PATCH', { expectedVersion: 0, changes: [image, title, effect].map(value => ({ id: value.id, value })) })
  }, fixture)
  await page.goto(`${origin.origin}/editor?project=${fixture.projectId}&revision=${fixture.revisionId}`, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some(button => button.textContent?.trim() === 'Render MP4' && !button.disabled))
  const exportsUrl = `/api/hyperframes/projects/${fixture.projectId}/exports`
  const idle = await page.evaluate(async url => (await (await fetch(url)).json()).videos?.length === 0, exportsUrl)
  if (!idle) throw new Error('Opening the layer editor created an export before the Render MP4 click.')
  const clickButton = label => page.locator(`::-p-xpath(//button[normalize-space(.)=${JSON.stringify(label)} and not(@disabled)])`).click()
  await clickButton('Render MP4')
  const ready = await (await page.waitForFunction(async projectId => {
    const response = await fetch(`/api/hyperframes/projects/${projectId}/exports`)
    const result = await response.json()
    if (result.videos?.some(video => video.status === 'failed')) throw new Error('The staging export failed.')
    return result.videos?.find(video => video.kind === 'layers' && video.status === 'ready') || false
  }, { timeout: 180_000, polling: 1000 }, fixture.projectId)).jsonValue()
  await clickButton('Saved videos')
  await page.waitForSelector('[role=dialog] a[href$="/download"]', { visible: true })
  await clickButton('Play')
  await page.waitForFunction(() => document.querySelector('[role=dialog] video')?.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA)
  const cookieHeader = jar => jar.map(({ name, value }) => `${name}=${value}`).join('; ')
  const mediaUrl = new URL(ready.videoUrl, origin)
  const unauthenticated = await fetch(mediaUrl)
  if (![401, 404].includes(unauthenticated.status)) throw new Error('The staged MP4 was readable without the owner session.')
  const other = await fetch(mediaUrl, { headers: { cookie: cookieHeader(otherCookies) } })
  if (other.status !== 404) throw new Error('The staged MP4 was readable by a different account.')
  const download = await page.$eval('[role=dialog] a[href$="/download"]', link => link.href)
  const response = await fetch(download, { headers: { cookie: cookieHeader(cookies) } })
  if (!response.ok) throw new Error('The saved browser MP4 could not be opened.')
  const bytes = Buffer.from(await response.arrayBuffer())
  const input = new Input({ source: new BufferSource(bytes), formats: [MP4] })
  try {
    const video = await input.getPrimaryVideoTrack()
    const stats = await video?.computePacketStats(302)
    if (!video || await video.getCodec() !== 'avc' || video.displayWidth !== 1080 || video.displayHeight !== 1920 || stats?.packetCount !== 300 ||
        Math.abs(stats.averagePacketRate - 30) > .1 || Math.abs(await input.computeDuration() - 10) > 1 / 30 || await input.getPrimaryAudioTrack()) {
      throw new Error('The staged file is not the expected 300-frame portrait MP4.')
    }
    return { report: { export_id: ready.id, project_id: fixture.projectId, bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'), width: 1080, height: 1920, frame_count: 300 }, bytes }
  } finally { input.dispose() }
}

async function runStagingBrowser() {
  const origin = new URL(process.env.APP_URL)
  const closeProxy = await stageLoopbackProxy(origin, process.env.R2_BUCKET)
  let browser
  try {
    const [owner, other] = await Promise.all([signUp(origin), signUp(origin)])
    // Puppeteer request interception can stall fetches from the export worker.
    browser = await puppeteer.launch({ executablePath: process.env.BROWSER_EXECUTABLE, headless: true, pipe: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage', `--proxy-server=${origin.origin}`, `--proxy-bypass-list=<-loopback>;${origin.host}`],
      defaultViewport: { width: 1440, height: 900 } })
    const { report } = await exerciseEditor(browser, origin, owner, other)
    process.stdout.write(JSON.stringify(report) + '\n')
  } finally {
    await browser?.close()
    closeProxy()
  }
}

if (import.meta.main) await runStagingBrowser()
