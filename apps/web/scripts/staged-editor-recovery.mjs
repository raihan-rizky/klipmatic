import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BufferSource, Input, MP4 } from 'mediabunny'

function workerFixture(fixture, phase) {
  const python = process.env.KLIPMATIC_FIXTURE_PYTHON
  const child = spawn(python || 'uv', [...(python ? [] : ['run', '--no-sync', 'python']),
    '-m', 'scripts.stage_layer_recovery', fixture.projectId, fixture.revisionId, phase], {
    cwd: process.env.KLIPMATIC_FIXTURE_CWD, stdio: ['pipe', 'pipe', 'pipe'],
  })
  let output = '', error = '', wake
  const first = new Promise(resolve => { wake = resolve })
  child.stdout.on('data', chunk => {
    output += chunk
    if (output.includes('first-ready')) wake()
  })
  child.stderr.on('data', chunk => { error = (error + chunk).slice(-6000) })
  const done = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', code => code === 0 ? resolve() : reject(new Error('Fixture worker failed. ' + error)))
  })
  void done.catch(() => {})
  return { first: phase === 'first' ? Promise.race([first, done.then(() => { if (!output.includes('first-ready')) throw new Error('First layer was never published.') })]) : done,
    done, resume: () => child.stdin.end('continue\n'), close: () => { if (child.exitCode === null) child.kill() } }
}

export async function exerciseEditorRecovery(browser, origin, cookies, db) {
  const context = await browser.createBrowserContext()
  await context.setCookie(...cookies.map(cookie => ({ ...cookie, url: origin.origin })))
  const page = await context.newPage()
  const click = async label => {
    try {
      await page.locator(`::-p-xpath(//button[normalize-space(.)=${JSON.stringify(label)} and not(@disabled)])`)
        .map(button => { button.scrollIntoView({ behavior: 'instant', block: 'center' }); return button }).click()
    } catch (error) { throw new Error('Could not click "' + label + '" in the recovery check.', { cause: error }) }
  }
  let fixture, first, retry, trigger
  const readySelector = id => `[data-layer-id="${id}"] [aria-label^="Hide "]`
  try {
    // Interrupt only the selected editor operation. Subsequent page loads use the real requests.
    await page.evaluateOnNewDocument(() => {
      const send = globalThis.fetch
      globalThis.fetch = async function (input, init) {
        const mode = window.fixturePatch
        if (window.fixtureHoldPoll && init?.method === 'GET' && String(input).includes('/layers?after=')) {
          return Response.json(null)
        }
        if (init?.method !== 'PATCH' || !String(input).endsWith('/layers')) return send(input, init)
        if (mode) {
          window.fixturePatch = ''
          if (mode === 'undo') {
            sessionStorage.setItem('fixture-delayed-patch', init.body)
            return new Promise(() => {})
          }
          if (mode === 'after') {
            const response = await send(input, init)
            if (!response.ok) return response
          }
          sessionStorage.setItem('fixture-patch-dropped', mode)
          throw new TypeError('Fixture interrupted the autosave response.')
        }
        const delayed = sessionStorage.getItem('fixture-delayed-patch')
        if (delayed && JSON.parse(init.body).changes.length === 0) {
          sessionStorage.removeItem('fixture-delayed-patch')
          const response = await send(input, { ...init, body: delayed })
          if (!response.ok) throw new Error('Could not commit the delayed autosave.')
          sessionStorage.setItem('fixture-delayed-patch-committed', 'yes')
        }
        return send(input, init)
      }
      const begin = XMLHttpRequest.prototype.open
      const upload = XMLHttpRequest.prototype.send
      const workerSend = Worker.prototype.postMessage
      Worker.prototype.postMessage = function (message, ...rest) {
        if (message?.document?.layers && message?.images) {
          sessionStorage.setItem('fixture-encode-count', String(Number(sessionStorage.getItem('fixture-encode-count') ?? 0) + 1))
        }
        return workerSend.call(this, message, ...rest)
      }
      XMLHttpRequest.prototype.open = function (method, url, ...rest) {
        this.fixtureMp4 = method === 'PUT' && String(url).includes('.mp4')
        return begin.call(this, method, url, ...rest)
      }
      XMLHttpRequest.prototype.send = function (body) {
        if (this.fixtureMp4 && sessionStorage.getItem('fixture-drop-upload')) {
          sessionStorage.removeItem('fixture-drop-upload')
          sessionStorage.setItem('fixture-upload-dropped', 'yes')
          this.dispatchEvent(new Event('error'))
          this.dispatchEvent(new Event('loadend'))
          return
        }
        return upload.call(this, body)
      }
    })
    await page.goto(new URL('/editor', origin).href, { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('button[aria-pressed="true"]')
    const blank = await page.evaluate(() => document.querySelector('[aria-label="Empty timeline"] button[aria-pressed="true"]')?.textContent?.trim())
    if (blank !== 'Empty layer') throw new Error('New editor did not start with an empty layer.')
    const previewActions = await page.$$eval('#hyperframes-prompt', inputs => {
      const form = inputs[0]?.closest('form')
      return [...(form?.querySelectorAll('button[type="submit"]') ?? [])].map(button => button.textContent.trim())
    })
    if (previewActions.length !== 1 || previewActions[0] !== 'Generate preview') {
      throw new Error('New editor did not offer a single preview action.')
    }
    await page.waitForFunction(() => [...document.querySelectorAll('[aria-label="Empty timeline"] button')].some(button =>
      button.textContent.trim() === 'Layer styles' && !button.disabled))
    await click('Style · Auto')
    await page.waitForSelector('[role="dialog"]')
    await page.keyboard.press('Escape')
    await page.waitForSelector('[role="dialog"]', { hidden: true })
    await click('Layer styles')
    await page.waitForSelector('[role="dialog"]')
    await click('Close')
    await click('Layer styles')
    await click('Add to timeline')
    await page.waitForSelector('[data-layer-id] button[aria-label="Hide Background"]')
    await click('Layer prompt')
    await page.waitForSelector('#layer-properties textarea')
    await click('Add starter')
    await page.locator('::-p-xpath(//*[@role="dialog"]//button[normalize-space(.)="Text"])').click()
    await click('Add to timeline')
    await page.waitForSelector('[data-layer-id] button[aria-label="Hide Text"]')
    const starterProject = new URL(page.url()).searchParams.get('project')
    const [starterJobs] = await db`select count(*)::int as count from jobs where project_id=${starterProject}`
    if (!starterProject || starterJobs.count !== 0) throw new Error('Adding starters created background work.')
    fixture = await page.evaluate(async () => {
      async function post(path, data) {
        const result = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...data, requestKey: crypto.randomUUID() }) })
        if (!result.ok) throw new Error('Could not create the isolated editor fixture.')
        return result.json()
      }
      const endpoint = '/api/hyperframes/projects'
      const { projectId } = await post(endpoint, {})
      const draft = { prompt: '', starterId: null, output: { width: 1080, height: 1920, fps: 30, duration: 30 }, assetIds: [], baseRevisionId: null }
      const { revisionId } = await post(endpoint + '/' + projectId + '/layers', { draft })
      return { projectId, revisionId }
    })
    if (!/^[a-f0-9-]{36}$/.test(fixture.projectId)) throw new Error('Unexpected fixture project ID.')
    trigger = 'editor_fixture_' + fixture.projectId.replaceAll('-', '')
    // Reserve only this fixture's jobs for the deterministic worker.
    await db.unsafe(`create function ${trigger}() returns trigger language plpgsql as $fixture$
      begin if new.project_id::text=tg_argv[0] and new.type='hyperframes_layers'
        then new.run_after='infinity'; end if; return new; end;
      $fixture$; create trigger ${trigger} before insert on jobs for each row
      execute function ${trigger}('${fixture.projectId}');`)
    const url = new URL('/editor?' + new URLSearchParams({ project: fixture.projectId, revision: fixture.revisionId }), origin)
    const api = `/api/hyperframes/projects/${fixture.projectId}/revisions/${fixture.revisionId}/layers`
    await page.goto(url.href, { waitUntil: 'domcontentloaded' })
    first = workerFixture(fixture, 'first')
    await first.first
    await page.waitForSelector(readySelector('beat-00'))
    const firstEditableAt = await page.evaluate(() => performance.timeOrigin + performance.now())
    await page.waitForSelector('[data-layer-id="beat-47"]')
    if (await page.$(readySelector('beat-47'))) throw new Error('The fixture tail was already settled when the first layer arrived.')
    first.resume()
    await first.done
    const [checkpoint] = await db`select a.queued_at,a.first_layer_at from hyperframe_layer_run_attempts a
      join hyperframe_layer_runs r on r.id=a.run_id where r.revision_id=${fixture.revisionId} and a.attempt=1`
    if (!checkpoint?.first_layer_at || firstEditableAt < checkpoint.first_layer_at.getTime()) {
      throw new Error('The browser did not observe a recorded first-layer checkpoint.')
    }
    const firstEditableMs = Math.round(firstEditableAt - checkpoint.queued_at.getTime())
    const firstLayerPollMs = Math.round(firstEditableAt - checkpoint.first_layer_at.getTime())
    await page.waitForSelector(readySelector('beat-47'))
    await page.locator('::-p-xpath(//*[@aria-label="Generation progress"]//button[normalize-space(.)="Retry with Luna"])').click()
    retry = workerFixture(fixture, 'retry')
    await retry.done
    const scene = async () => page.evaluate(async path => (await (await fetch(path)).json()).document, api)
    await page.waitForSelector(readySelector('beat-24'))
    if ((await scene()).layers.length !== 48) throw new Error('Reload fixture has the wrong layer count.')

    const title = '#layer-properties textarea'
    const titleRow = '[data-layer-id="beat-00"] [data-select-layer]'
    const selectTitle = () => page.locator(titleRow).click()
    async function editWithInterruption(mode, text) {
      await page.evaluate(flag => {
        window.fixturePatch = flag
        window.fixtureHoldPoll = flag === 'after'
        sessionStorage.removeItem('fixture-patch-dropped')
      }, mode)
      await selectTitle()
      await page.locator(title).fill(text)
      await page.waitForFunction(flag => sessionStorage.getItem('fixture-patch-dropped') === flag, {}, mode)
      await page.waitForFunction(() => document.body.innerText.includes('Saved on this device'))
      if (mode === 'after' && (await scene()).layers.find(layer => layer.id === 'beat-00').text !== text) {
        throw new Error('The fixture did not commit before dropping the response.')
      }
      await page.reload({ waitUntil: 'domcontentloaded' })
      try {
        await page.waitForFunction(async (path, expected) => {
          const result = await fetch(path)
          return result.ok && (await result.json()).document.layers.find(layer => layer.id === 'beat-00')?.text === expected
        }, { polling: 500, timeout: 20_000 }, api, text)
      } catch {
        const diagnostics = await page.evaluate(async () => ({
          current: [...document.querySelectorAll('[role="alert"],[aria-label="Draft recovery"],[role="status"]')]
            .map(node => node.textContent?.trim()).filter(Boolean).slice(0, 20),
          locks: (await navigator.locks.query()).held?.length,
          journals: await new Promise(resolve => {
            const open = indexedDB.open('klipmatic-editor-recovery')
            open.onerror = () => resolve(-1)
            open.onsuccess = () => {
              const request = open.result.transaction('drafts').objectStore('drafts').count()
              request.onsuccess = () => { open.result.close(); resolve(request.result) }
            }
          }),
        }))
        throw new Error('Could not replay the ' + mode + ' autosave. ' + JSON.stringify(diagnostics))
      }
    }
    await editWithInterruption('before', 'Why does ice float?')
    await editWithInterruption('after', 'Why Ice Floats')

    const savedVersion = await page.evaluate(async path => (await (await fetch(path)).json()).version, api)
    await page.evaluate(() => { window.fixturePatch = 'undo' })
    await selectTitle()
    await page.locator(title).fill('This headline was undone')
    await page.waitForFunction(() => sessionStorage.getItem('fixture-delayed-patch'))
    await page.click('button[aria-label="Undo"]')
    await page.waitForFunction(selector => document.querySelector(selector)?.value === 'Why Ice Floats' &&
      document.body.innerText.includes('Saved on this device'), {}, title)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForFunction(async (path, version) => {
      if (sessionStorage.getItem('fixture-delayed-patch-committed') !== 'yes') return false
      const result = await (await fetch(path)).json()
      return result.version > version + 1 && result.document.layers.find(layer => layer.id === 'beat-00')?.text === 'Why Ice Floats'
    }, { polling: 500, timeout: 20_000 }, api, savedVersion)

    await page.evaluate(() => { window.fixturePatch = 'before'; sessionStorage.removeItem('fixture-patch-dropped') })
    await selectTitle()
    await page.locator(title).fill('Why Does Ice Float?')
    await page.waitForFunction(() => sessionStorage.getItem('fixture-patch-dropped') === 'before')
    const secondTab = await context.newPage()
    try {
      await secondTab.goto(url.href, { waitUntil: 'domcontentloaded' })
      await secondTab.waitForSelector(readySelector('beat-00'))
      await secondTab.locator(titleRow).click()
      await secondTab.locator(title).fill('The second tab headline')
      await secondTab.waitForFunction(async path => {
        const result = await (await fetch(path)).json()
        return result.document.layers.find(layer => layer.id === 'beat-00')?.text === 'The second tab headline'
      }, { polling: 500 }, api)
    } finally {
      await secondTab.close()
    }
    const review = '[aria-label="Draft recovery"]'
    await page.waitForSelector(review + ' input[type="checkbox"]')
    await page.click(review + ' input[type="checkbox"]')
    await click('Apply reviewed edits')
    await page.waitForFunction(async path => {
      const result = await (await fetch(path)).json()
      return result.document.layers.find(layer => layer.id === 'beat-00')?.text === 'Why Does Ice Float?'
    }, { polling: 500 }, api)

    await page.evaluate(() => sessionStorage.setItem('fixture-drop-upload', 'yes'))
    await click('Render MP4')
    await page.waitForFunction(() => sessionStorage.getItem('fixture-upload-dropped') === 'yes' &&
      document.body.innerText.includes('Retry save'), { timeout: 120_000 })
    const [pending] = await db`select id,content_hash,sha256,attempt from hyperframe_exports where project_id=${fixture.projectId}`
    if (!pending?.sha256 || Number(pending.attempt) < 1) throw new Error('The interrupted save has no frozen MP4.')
    await page.reload({ waitUntil: 'domcontentloaded' })
    // A timed-out tab may still hold the prior lease until its keepalive cancellation arrives.
    await page.waitForFunction(async path => {
      const response = await fetch(path)
      return response.ok && (await response.json()).state === 'retryable'
    }, { polling: 900, timeout: 135_000 }, `/api/hyperframes/projects/${fixture.projectId}/exports/${pending.id}/browser`)
    const resumePath = `/api/hyperframes/projects/${fixture.projectId}/exports/${pending.id}/browser/resume`
    const [resume] = await Promise.all([
      page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === resumePath),
      click('Resume save'),
    ])
    if (!resume.ok()) throw new Error('The interrupted export could not resume. HTTP ' + resume.status())
    await page.waitForFunction(() => {
      const retry = [...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Retry save')
      if (retry) throw new Error('Resumed upload failed. ' + retry.closest('[role="status"]')?.innerText)
      return document.body.innerText.includes('MP4 saved.')
    }, { timeout: 150_000 })
    await page.locator('::-p-xpath(//div[@role="status"]//button[normalize-space(.)="Saved videos"])').click()
    await page.waitForSelector('[role="dialog"] a[href$="/download"]')
    await page.locator('::-p-xpath(//*[@role="dialog"]//button[normalize-space(.)="Play"])').click()
    await page.waitForFunction(() => document.querySelector('[role="dialog"] video')?.readyState >= 2)
    const file = await fetch(new URL(`/api/hyperframes/projects/${fixture.projectId}/exports/${pending.id}/download`, origin),
      { headers: { cookie: cookies.map(({ name, value }) => `${name}=${value}`).join('; ') } })
    if (!file.ok) throw new Error('The saved MP4 could not be downloaded.')
    const bytes = Buffer.from(await file.arrayBuffer())
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const [final] = await db`select id,content_hash,sha256,status,snapshot,
      (select count(*)::int from hyperframe_exports where project_id=${fixture.projectId}) as exports,
      (select count(*)::int from jobs where project_id=${fixture.projectId} and type in ('hyperframes_export','hyperframes_render')) as render_jobs
      from hyperframe_exports where id=${pending.id}`
    if (final?.status !== 'ready' || final.exports !== 1 || final.render_jobs !== 0 ||
        final.sha256 !== sha256 || pending.sha256 !== sha256 || pending.content_hash !== final.content_hash ||
        final.snapshot.layers.length !== 48 || await page.evaluate(() => sessionStorage.getItem('fixture-encode-count')) !== '1') {
      throw new Error('The saved file does not match the single frozen browser export.')
    }
    const input = new Input({ source: new BufferSource(bytes), formats: [MP4] })
    try {
      const video = await input.getPrimaryVideoTrack()
      const stats = await video?.computePacketStats(902)
      if (!video || video.displayWidth !== 1080 || video.displayHeight !== 1920 || stats?.packetCount !== 900) {
        throw new Error('Recovered MP4 has invalid frame count or dimensions.')
      }
    } finally { input.dispose() }
    const directory = await mkdtemp(join(tmpdir(), 'klipmatic-editor-recovery-'))
    const media = join(directory, 'science-short.mp4')
    try {
      await writeFile(media, bytes)
      const decoded = spawnSync('ffmpeg', ['-v', 'error', '-xerror', '-i', media, '-map', '0:v:0', '-f', 'null', '-'],
        { encoding: 'utf8', timeout: 45_000 })
      if (decoded.status !== 0) throw new Error('Recovered MP4 did not decode cleanly. ' + (decoded.stderr || decoded.error || ''))
    } finally {
      await unlink(media).catch(() => {})
      await rmdir(directory)
    }
    return { layer_count: 48, frame_count: 900, sha256, server_render_jobs: 0, export_id: pending.id,
      first_editable_ms: firstEditableMs, first_layer_poll_ms: firstLayerPollMs }
  } finally {
    first?.close()
    retry?.close()
    await context.close()
    if (trigger) await db.unsafe(`drop trigger if exists ${trigger} on jobs; drop function if exists ${trigger}()`)
  }
}
