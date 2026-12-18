import { createHash, randomUUID } from 'node:crypto'
import { createServerClient } from '@supabase/ssr'
import { BufferSource, Input, MP4 } from 'mediabunny'
import postgres from 'postgres'
import puppeteer from 'puppeteer-core'
import { stageLoopbackProxy } from './stage-loopback-proxy.mjs'
import { exerciseEditorRecovery } from './staged-editor-recovery.mjs'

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

async function queueFixtureLayer(db, fixture) {
  const runId = randomUUID()
  const layer = { id: 'late-color', kind: 'shape', name: 'Late color', groupId: null, hidden: false, opacity: 1,
    start: 0, end: 300, x: 0, y: 0, width: 1, height: 1, shape: 'rectangle', color: '#ff00ee' }
  await db.begin(async tx => {
    const [scene] = await tx`select sequence from hyperframe_layer_scenes where project_id=${fixture.projectId}
      and revision_id=${fixture.revisionId} for update`
    if (!scene) throw new Error('The partial export fixture could not be loaded.')
    await tx`insert into hyperframe_layer_runs (id,project_id,revision_id,ordinal,request,status)
      values (${runId},${fixture.projectId},${fixture.revisionId},${Number(scene.sequence) + 1},'{"mode":"scene"}','running')`
    await tx`insert into hyperframe_layer_run_attempts
      (run_id,attempt,mode,preset,has_media,queued_at,claimed_at,dispatched_at,first_content_at,slots)
      values (${runId},1,'scene',false,false,now(),now(),now(),now(),${tx.json([{ id: layer.id, state: 'pending' }])})`
    await tx`update hyperframe_layer_scenes set state='generating',sequence=sequence+1,pending=${tx.json([{
      id: layer.id, kind: layer.kind, name: layer.name, status: 'pending', runId, start: layer.start, end: layer.end,
    }])} where revision_id=${fixture.revisionId}`
  })
  return async () => db.begin(async tx => {
    await tx`update hyperframe_layer_scenes set state='ready',sequence=sequence+1,pending='[]',
      document=jsonb_set(document,'{layers}',(document->'layers') || ${tx.json([layer])}) where revision_id=${fixture.revisionId}`
    await tx`select record_layer_generation_slots(${runId},1,null,${tx.json([{ id: layer.id, state: 'ready' }])})`
    await tx`update hyperframe_layer_runs set status='done' where id=${runId}`
  })
}

export async function exerciseEditor(browser, origin, cookies, otherCookies, anonymousStatus = 401, partialDb) {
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
  const releaseLayer = partialDb ? await queueFixtureLayer(partialDb, fixture) : null
  const renderLabel = releaseLayer ? 'Render ready layers' : 'Render MP4'
  await page.goto(`${origin.origin}/editor?project=${fixture.projectId}&revision=${fixture.revisionId}`, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(label => [...document.querySelectorAll('button')].some(button => button.textContent?.trim() === label && !button.disabled),
    {}, renderLabel)
  const exportsUrl = `/api/hyperframes/projects/${fixture.projectId}/exports`
  const idle = await page.evaluate(async url => (await (await fetch(url)).json()).videos?.length === 0, exportsUrl)
  if (!idle) throw new Error('Opening the layer editor created an export before the Render MP4 click.')
  const button = (label, scope = '') =>
    page.locator(`::-p-xpath(${scope}//button[normalize-space(.)=${JSON.stringify(label)} and not(@disabled)])`)
  const clickButton = async (label, scope = '') => {
    try {
      await button(label, scope)
        .map(element => { element.scrollIntoView({ behavior: 'instant', block: 'center' }); return element }).click()
    } catch (error) { throw new Error('Could not click "' + label + '" in the export check.', { cause: error }) }
  }
  if (releaseLayer) {
    const [before] = await partialDb`select count(*)::int as count from hyperframe_exports where project_id=${fixture.projectId}`
    if (before.count) throw new Error('Opening the editor started an export before the user clicked.')
    await page.click('[data-layer-id="title"] [data-select-layer]')
    await page.locator('#layer-properties textarea').fill('Frozen headline')
    await page.locator('::-p-xpath(//*[@id="layer-properties"]//label[normalize-space(text()[1])="Start (frame)"]//input)').fill('22')
    await page.keyboard.press('Tab')
    const render = await button(renderLabel).waitHandle()
    await render.focus()
    if (!await render.evaluate(element => element === document.activeElement)) {
      throw new Error('The partial export button could not be focused.')
    }
    const reserved = page.waitForResponse(response => response.request().method() === 'POST' &&
      new URL(response.url()).pathname.endsWith('/layers/browser-export'))
    await page.keyboard.press('Enter')
    const reservation = await reserved.catch(error => {
      throw new Error('The partial export button sent no export request.', { cause: error })
    })
    if (!reservation.ok()) throw new Error('The partial export request failed with HTTP ' + reservation.status() + '.')
    const claim = await reservation.json()
    await releaseLayer()
    await page.waitForSelector('[data-layer-id="late-color"] button[aria-label="Hide Late color"]')
    const [frozen] = await partialDb`select snapshot,(select count(*)::int from hyperframe_exports where project_id=${fixture.projectId}) attempts,
      (select count(*)::int from jobs where project_id=${fixture.projectId} and type in ('hyperframes_render','hyperframes_export')) server_jobs
      from hyperframe_exports where id=${claim.exportId} and project_id=${fixture.projectId}`
    const title = frozen?.snapshot.layers.find(layer => layer.id === 'title')
    if (frozen?.attempts !== 1 || frozen.server_jobs || title?.text !== 'Frozen headline' || title.start !== 22 ||
        frozen.snapshot.layers.some(layer => layer.id === 'late-color')) {
      throw new Error('The partial export did not freeze the clicked timeline.')
    }
  } else await clickButton(renderLabel)
  await clickButton('Saved videos')
  const downloadLink = '[role=dialog] a[href$="/download"]'
  await page.waitForSelector(downloadLink, { visible: true, timeout: 180_000 })
  const download = new URL(await page.$eval(downloadLink, link => link.href))
  const expected = new RegExp(`^${exportsUrl}/([a-f0-9-]{36})/download$`)
  const exportId = expected.exec(download.pathname)?.[1]
  if (!exportId || download.origin !== origin.origin) throw new Error('Saved Videos returned an unexpected download link.')
  await clickButton('Play', '//*[@role="dialog"]')
  await page.waitForFunction(() => document.querySelector('[role=dialog] video')?.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA)
  if (releaseLayer) {
    const pixels = await page.$eval('[role=dialog] video', video => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 1
      const context = canvas.getContext('2d')
      context.drawImage(video, 0, 0, 1, 1, 0, 0, 1, 1)
      return Array.from(context.getImageData(0, 0, 1, 1).data)
    })
    if (pixels[0] > 180 && pixels[1] < 90 && pixels[2] > 170) throw new Error('A late layer leaked into the exported pixels.')
  }
  const cookieHeader = jar => jar.map(({ name, value }) => `${name}=${value}`).join('; ')
  const mediaUrl = new URL(`${exportsUrl}/${exportId}/video`, origin)
  const unauthenticated = await fetch(mediaUrl)
  if (unauthenticated.status !== anonymousStatus) throw new Error('The staged MP4 was readable without the owner session.')
  const other = await fetch(mediaUrl, { headers: { cookie: cookieHeader(otherCookies) } })
  if (other.status !== 404) throw new Error('The staged MP4 was readable by a different account.')
  const response = await fetch(download, { headers: { cookie: cookieHeader(cookies) } })
  if (!response.ok) throw new Error('The saved browser MP4 could not be opened.')
  const bytes = Buffer.from(await response.arrayBuffer())
  const input = new Input({ source: new BufferSource(bytes), formats: [MP4] })
  try {
    const video = await input.getPrimaryVideoTrack()
    const stats = await video?.computePacketStats(302)
    if (!video || await video.getCodec() !== 'avc' || video.displayWidth !== 1080 || video.displayHeight !== 1920 || stats?.packetCount !== 300 ||
        Math.abs(stats.averagePacketRate - 30) > .1 || Math.abs(await video.computeDuration() - await video.getFirstTimestamp() - 10) > 1 / 30 ||
        await input.getPrimaryAudioTrack()) {
      throw new Error('The staged file is not the expected 300-frame portrait MP4.')
    }
    return { report: { export_id: exportId, project_id: fixture.projectId, bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'), width: 1080, height: 1920, frame_count: 300 }, bytes }
  } finally { input.dispose(); await page.close() }
}

async function runStagingBrowser() {
  const origin = new URL(process.env.APP_URL)
  const closeProxy = await stageLoopbackProxy(origin, process.env.R2_BUCKET)
  const partialDb = process.env.KLIPMATIC_CHECK_PARTIAL_LAYER_EXPORT === '1'
    ? postgres(process.env.DATABASE_URL, { max: 1 }) : undefined
  let browser
  try {
    const [owner, other] = await Promise.all([signUp(origin), signUp(origin)])
    // Puppeteer request interception can stall fetches from the export worker.
    browser = await puppeteer.launch({ executablePath: process.env.BROWSER_EXECUTABLE, headless: true, pipe: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage', `--proxy-server=${origin.origin}`, `--proxy-bypass-list=<-loopback>;${origin.host}`],
      defaultViewport: { width: 1440, height: 900 } })
    console.error('Staging browser: export completed timeline')
    const { report } = await exerciseEditor(browser, origin, owner, other)
    if (partialDb) {
      console.error('Staging browser: export while generating')
      await exerciseEditor(browser, origin, owner, other, 401, partialDb)
      console.error('Staging browser: recover editor and interrupted export')
      report.recovery = await exerciseEditorRecovery(browser, origin, owner, partialDb)
    }
    process.stdout.write(JSON.stringify(report) + '\n')
  } finally {
    await browser?.close()
    await partialDb?.end()
    closeProxy()
  }
}

if (import.meta.main) await runStagingBrowser()
