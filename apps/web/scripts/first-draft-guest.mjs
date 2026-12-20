import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { mkdir, rename } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import puppeteer from 'puppeteer-core'

// A separate persistent guest profile and one durable receipt for this first attempt.
function receipt(out, origin) {
  const file = path.join(out, 'guest-receipt.json')
  const state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { origin: origin.origin }
  assert.equal(state.origin, origin.origin)
  function record(data) {
    Object.assign(state, data)
    writeFileSync(file + '.tmp', JSON.stringify(state, null, 2), { mode: 0o600 })
    renameSync(file + '.tmp', file)
  }
  return { state, record }
}

async function request(page, url, method = 'GET', data) {
  return page.evaluate(async ({ url, method, data }) => {
    const response = await fetch(url, { method, cache: 'no-store', headers: { 'Content-Type': 'application/json' },
      ...(data && { body: JSON.stringify(data) }) })
    if (!response.ok) throw Error(method + ' ' + url + ': HTTP ' + response.status)
    return response.json()
  }, { url, method, data })
}

const button = (page, text) => page.locator('::-p-xpath(//button[normalize-space(.)=' + JSON.stringify(text) + ' and not(@disabled)])').click()
const root = id => '/api/hyperframes/projects/' + id
const scenePath = (project, rev) => root(project) + '/revisions/' + rev + '/layers'
const editor = (origin, project, revision) => origin.origin + '/editor?' + new URLSearchParams({ project, revision })

async function balance(page) {
  const { owner, balance } = await request(page, '/api/generation')
  return { owner, guest: balance.guest, left: balance.left, pending: balance.pending, allowance: balance.tier.videos }
}

async function waitForResult(get, seconds, reason) {
  const deadline = Date.now() + seconds * 1000
  do {
    const value = await get()
    if (value) return value
    await delay(1200)
  } while (Date.now() < deadline)
  throw Error(reason)
}

async function download(page, browser, href, out, file) {
  const dir = path.join(out, 'downloads')
  await mkdir(dir, { recursive: true })
  const cdp = await browser.target().createCDPSession()
  try {
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: dir, eventsEnabled: true })
    const link = 'a[href$="' + new URL(href).pathname + '"]'
    await page.waitForSelector(link, { visible: true, timeout: 240000 })
    let guid, completed = false, canceled = false
    cdp.on('Browser.downloadWillBegin', event => { if (event.url === href) guid = event.guid })
    cdp.on('Browser.downloadProgress', event => {
      if (event.guid === guid) { completed = event.state === 'completed'; canceled = event.state === 'canceled' }
    })
    await page.click(link)
    await waitForResult(() => { if (canceled) throw Error('Guest download canceled'); return completed }, 180, 'Download timed out')
    await rename(path.join(dir, guid), file)
  } finally { await cdp.detach() }
}

async function exportRevision(browser, page, origin, out, receipt, revision, prefix) {
  const { state, record } = receipt
  const file = path.join(out, prefix + '.mp4')
  if (existsSync(file)) return file
  const exportKey = prefix + 'ExportId', started = prefix + 'ExportStarted'
  const api = scenePath(state.project, revision)
  const url = editor(origin, state.project, revision)
  if (page.url() !== url) await page.goto(url, { waitUntil: 'domcontentloaded' })
  if (!state[started]) {
    const reservation = page.waitForResponse(res => res.url() === origin.origin + api + '/browser-export' &&
      res.request().method() === 'POST', { timeout: 120000 })
    // Keep both promises observed even when the button or reservation fails.
    record({ [started]: true })
    const [res] = await Promise.all([reservation, button(page, 'Render MP4')])
    assert.ok(res.ok(), 'Export reservation failed with HTTP ' + res.status())
    const frozen = JSON.parse(res.request().postData()).document
    writeFileSync(path.join(out, prefix + '-snapshot.json'), JSON.stringify(frozen))
    record({ [exportKey]: (await res.json()).exportId })
  }
  // The project is private to this test. Recover the original export after a reload.
  if (!state[exportKey]) {
    const { videos } = await request(page, root(state.project) + '/exports')
    const matches = videos.filter(item => item.revisionId === revision)
    assert.equal(matches.length, 1, 'Could not identify the original export in this guest profile')
    record({ [exportKey]: matches[0].id })
  }
  const href = origin.origin + root(state.project) + '/exports/' + state[exportKey] + '/download'
  if (!await page.$('[role=dialog]')) await button(page, 'Saved videos')
  await download(page, browser, href, out, file)
  return file
}

async function guestSession(origin, out, launch, work) {
  const log = receipt(out, origin)
  const browser = await puppeteer.launch({ ...launch, userDataDir: path.join(out, 'guest-profile'),
    defaultViewport: { width: 1440, height: 1000 } })
  try {
    const page = await browser.newPage()
    await page.goto(origin.origin + '/editor', { waitUntil: 'domcontentloaded' })
    return await work(browser, page, log)
  } catch (error) {
    log.record({ firstError: log.state.firstError ?? String(error.message), lastError: String(error.message), errorAt: new Date().toISOString() })
    throw error
  } finally { await browser.close() }
}

async function submitFirst(page, origin, prompt, log) {
  const { state, record } = log
  if (!state.submittedAt) {
    const before = await balance(page)
    assert.ok(before.guest && !before.owner && before.left === 3 && before.allowance === 3 && before.pending === 0,
      'Expected a fresh guest with three generations')
    await page.waitForSelector('#hyperframes-prompt')
    if (!await page.$eval('#hyperframes-prompt', el => !!el.offsetHeight)) await button(page, 'Project')
    const options = 'button[aria-controls="hyperframe-options"]'
    if (await page.$eval(options, el => el.getAttribute('aria-expanded') !== 'true')) await page.click(options)
    await page.select('label:has(option[value="portrait"]) select', 'portrait')
    await page.select('label:has(option[value="15"]) select', '15')
    const sound = '#hyperframe-options input[type="checkbox"]'
    if (!await page.$eval(sound, el => el.checked)) await page.click(sound)
    await page.locator('#hyperframes-prompt').fill(prompt)
    const endpoint = /^\/api\/hyperframes\/projects\/([\da-f-]{36})\/revisions$/
    page.on('request', req => {
      const target = new URL(req.url()), match = endpoint.exec(target.pathname)
      if (target.origin !== origin.origin || req.method() !== 'POST' || !match) return
      const payload = JSON.parse(req.postData())
      record({ project: match[1], requestKey: payload.requestKey })
    })
    record({ before, submittedAt: Date.now() })
    const pending = page.waitForResponse(res => new URL(res.url()).origin === origin.origin &&
      endpoint.test(new URL(res.url()).pathname) && res.request().method() === 'POST', { timeout: 120000 })
    const [res] = await Promise.all([pending, button(page, 'Generate preview')])
    assert.ok(res.ok(), 'Guest generation returned HTTP ' + res.status())
    record({ revision: (await res.json()).revisionId })
  }
  if (!state.revision) {
    assert.ok(state.project && state.requestKey, 'Submission started without a confirmed receipt; inspect this same profile')
    const found = await request(page, root(state.project) + '/requests/' + state.requestKey)
    assert.ok(found.receipt?.revisionId, 'Original submission has no revision receipt')
    record({ revision: found.receipt.revisionId })
  }
}

export function downloadFirstGuestDraft(origin, out, prompt, launch) {
  return guestSession(origin, out, launch, async (browser, page, log) => {
    const { state, record } = log
    await submitFirst(page, origin, prompt, log)
    await page.goto(editor(origin, state.project, state.revision), { waitUntil: 'domcontentloaded' })
    const ready = await waitForResult(async () => {
      const scene = await request(page, scenePath(state.project, state.revision))
      if (scene.state === 'failed') throw Error('First generation failed: ' + scene.error)
      if (!state.firstPreviewMs && scene.document.layers.some(layer => layer.kind !== 'background' && layer.kind !== 'sound'))
        record({ firstPreviewMs: Date.now() - state.submittedAt })
      return scene.state === 'ready' && !scene.pending.length && scene
    }, 720, 'The submitted revision has not finished')
    const run = ready.generation?.scene
    const generated = await balance(page)
    assert.ok(generated.guest && generated.owner && (!state.generated || state.generated.owner === generated.owner),
      'Reopen the persistent guest profile for this revision')
    record({ runId: run?.runId, workerAttempt: run?.attempt, readyAt: run?.finishedAt, generated })
    // Provider retries inside a worker attempt have separate metering records.
    if (process.env.KLIPMATIC_BENCHMARK_DATABASE_URL && run?.runId) {
      const postgres = (await import('postgres')).default
      const db = postgres(process.env.KLIPMATIC_BENCHMARK_DATABASE_URL, { max: 1 })
      try {
        const [usage] = await db`select count(*)::int as calls from generation_calls where run_id=${run.runId}`
        const attempts = await db`select attempt,prompt_bytes from hyperframe_layer_run_attempts where run_id=${run.runId} order by attempt`
        record({ providerCalls: usage.calls, workerInputs: attempts })
      } finally { await db.end() }
    }
    const file = await exportRevision(browser, page, origin, out, log, state.revision, 'guest-kopi-pagi')
    const snapshot = path.join(out, 'guest-kopi-pagi-snapshot.json')
    if (existsSync(snapshot)) assert.deepEqual(JSON.parse(readFileSync(snapshot, 'utf8')), ready.document)
    await page.reload({ waitUntil: 'domcontentloaded' })
    const after = await balance(page)
    record({ after })
    assert.ok(after.guest && after.left === 2 && after.pending === 0 && after.owner && after.owner === state.generated.owner,
      'Guest quota after download and refresh must be 2 with zero pending')
    return { doc: ready.document, file }
  })
}

export function verifyEditedGuestCopy(origin, out, original, launch) {
  return guestSession(origin, out, launch, async (browser, page, log) => {
    const { state, record } = log
    const parent = scenePath(state.project, state.revision)
    if (!state.copy) {
      if (!state.copyKey) record({ copyKey: randomUUID() })
      record({ copy: (await request(page, parent + '/fork', 'POST', { requestKey: state.copyKey, document: original })).revisionId })
    }
    assert.notEqual(state.copy, state.revision)
    const copy = scenePath(state.project, state.copy)
    const scene = await request(page, copy)
    const [closing] = original.groups.slice(-1)
    const part = original.layers.find(l => l.groupId === closing.id && l.kind === 'shape' && !l.link)
    const title = original.layers.find(l => l.groupId === closing.id && l.kind === 'text')
    const sound = original.layers.find(l => l.kind === 'sound')
    const edits = [[part, 'x', part.x + .015], [title, 'text', 'Sampai besok'], [sound, 'volume', .22]]
    const changes = edits.map(([layer, field, value]) => ({ id: layer.id, fields: [field], value: { ...layer, [field]: value } }))
    if (edits.some(([layer, field, value]) => scene.document.layers.find(item => item.id === layer.id)[field] !== value))
      await request(page, copy, 'PATCH', { changes, expectedVersion: scene.version })
    await page.goto(editor(origin, state.project, state.copy), { waitUntil: 'domcontentloaded' })
    const reopened = (await request(page, copy)).document
    for (const [layer, field, value] of edits) assert.equal(reopened.layers.find(item => item.id === layer.id)[field], value)
    assert.deepEqual((await request(page, parent)).document, original)
    const file = await exportRevision(browser, page, origin, out, log, state.copy, 'guest-edited-copy')
    const after = await balance(page)
    assert.equal(after.owner, state.after.owner); assert.equal(after.left, 2); assert.equal(after.pending, 0)
    record({ copyReopenedAndExported: true })
    return { file, doc: reopened }
  })
}
