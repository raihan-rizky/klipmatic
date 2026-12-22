import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { makeLayer } from '../../../packages/hyperframes/src/layers'
import { stageLoopbackProxy } from './stage-loopback-proxy.mjs'
import { launchStagingBrowser, signUpStagingOwner } from './staging-browser-session.mjs'
import { installRealtimeProbe } from './staged-realtime-socket.mjs'
import workerSource from './staged-realtime-worker.py'

const layer = { ...makeLayer('shape', 'realtime-fixture', 0, 150), name: 'Realtime fixture' }
const layerSelector = '[data-layer-id="' + layer.id + '"]'
const readySelector = layerSelector + ' [aria-label="Hide ' + layer.name + '"]'
const wait = { polling: 50, timeout: 30_000 }

async function createProject(page) {
  return page.evaluate(async () => {
    const root = '/api/hyperframes/projects'
    async function post(path, data) {
      const result = await fetch(path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...data, requestKey: crypto.randomUUID() }),
      })
      if (!result.ok) throw new Error('Staging project fixture could not be created.')
      return result.json()
    }
    const { projectId } = await post(root, {})
    const draft = { prompt: '', starterId: null, assetIds: [], baseRevisionId: null,
      output: { width: 1080, height: 1920, fps: 30, duration: 10 } }
    const { revisionId } = await post(root + '/' + projectId + '/layers', { draft })
    return { projectId, revisionId }
  })
}

async function queueFixture(db, { projectId, revisionId }, jobId) {
  const runId = randomUUID()
  return db.begin(async tx => {
    const [scene] = await tx`
      select p.user_id, s.sequence from hyperframe_layer_scenes s join projects p on p.id=s.project_id
      where p.id=${projectId} and s.revision_id=${revisionId} for update of s`
    if (!scene) throw new Error('The staged editor scene is missing.')
    const sequence = Number(scene.sequence) + 1
    const pending = { ...layer, status: 'pending', runId, before: [], draft: layer }
    await tx`update hyperframe_layer_scenes set pending=${tx.json([pending])}, state='pending', sequence=${sequence}
      where revision_id=${revisionId}`
    await tx`insert into hyperframe_layer_runs (id,project_id,revision_id,ordinal,request)
      values (${runId},${projectId},${revisionId},${sequence},${tx.json({ mode: 'scene', prompt: 'Fixture layer', slots: [layer] })})`
    await tx`insert into jobs (id,type,project_id,user_id,payload,max_attempts,run_after)
      values (${jobId},'hyperframes_layers',${projectId},${scene.user_id},
              ${tx.json({ revision_id: revisionId, run_id: runId })},1,'infinity')`
    return scene.user_id
  })
}

function completeInWorker(jobId) {
  return new Promise((resolve, reject) => {
    const child = spawn('uv', ['run', '--no-sync', 'python', '-', jobId], {
      timeout: 90_000, stdio: ['pipe', 'ignore', 'ignore'],
    })
    child.once('error', reject)
    child.once('close', code => code === 0 ? resolve() : reject(new Error('Fixture worker exited before completion.')))
    child.stdin.once('error', reject)
    child.stdin.end(workerSource)
  })
}

async function replicationEvidence(db, ownerId, jobId) {
  const [replication] = await db`
    select current_setting('wal_level') = 'logical' as logical,
      exists (select 1 from pg_publication_tables
        where pubname='supabase_realtime' and schemaname='public' and tablename='jobs') as jobs_published,
      (select count(*)::int from pg_replication_slots
        where database=current_database() and slot_type='logical' and active) as active_slots`
  const [tables] = await db`select to_regclass('realtime.subscription') is not null as subscriptions`
  const subscriptions = tables.subscriptions ? (await db`
    select count(*)::int as all_jobs,
      count(*) filter (where claims->>'role'='authenticated' and claims->>'sub'=${ownerId})::int as owner
    from realtime.subscription where entity = 'public.jobs'::regclass`)[0] : undefined
  const ownerCanRead = await db.begin(async tx => {
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ role: 'authenticated', sub: ownerId })}, true)`
    await tx`set local role authenticated`
    const [row] = await tx`select exists(select 1 from public.jobs where id=${jobId}) as visible`
    return row.visible
  })
  return { ...replication, ownerCanRead, subscriptions }
}

async function run() {
  const started = performance.now()
  const [revision, deploymentId] = process.argv.slice(2)
  const report = { revision, deployment_id: deploymentId, status: 'failed', stage: 'setup' }
  let closeProxy, browser, db, page, ownerId
  try {
    if (!/^[0-9a-f]{40}$/.test(revision) || !/^klipmatic-stage-[a-z0-9-]+$/.test(deploymentId)) {
      throw new Error('Expected the staging project and revision.')
    }
    const origin = new URL(process.env.APP_URL)
    const bundleOrigin = new URL(process.env.KLIPMATIC_WEB_BUNDLE_ORIGIN).origin
    closeProxy = await stageLoopbackProxy(origin, process.env.R2_BUCKET)
    db = postgres(process.env.DATABASE_URL, { max: 1, connect_timeout: 10 })
    report.stage = 'authentication'
    const cookies = await signUpStagingOwner(origin)
    browser = await launchStagingBrowser(origin)
    const context = await browser.createBrowserContext()
    await context.setCookie(...cookies.map(cookie => ({ ...cookie, url: origin.origin })))
    const createPage = await context.newPage()
    await createPage.goto(origin.origin + '/editor', { waitUntil: 'domcontentloaded', timeout: 35_000 })
    report.stage = 'fixture'
    const fixture = await createProject(createPage)
    await createPage.close()
    if (![fixture.projectId, fixture.revisionId].every(id => /^[a-f0-9-]{36}$/.test(id))) {
      throw new Error('Invalid staging fixture IDs.')
    }
    const jobId = randomUUID()
    report.project_id = fixture.projectId
    report.job_id = jobId
    ownerId = await queueFixture(db, fixture, jobId)

    report.stage = 'subscription'
    page = await context.newPage()
    await page.evaluateOnNewDocument(installRealtimeProbe, {
      stagingOrigin: origin.origin, bundleOrigin, anonKey: process.env.SUPABASE_ANON_KEY,
      topic: 'realtime:layer-jobs:' + fixture.revisionId, projectId: fixture.projectId, jobId, ownerId,
    })
    const editor = new URL('/editor', origin)
    editor.search = new URLSearchParams({ project: fixture.projectId, revision: fixture.revisionId })
    await page.goto(editor.href, { waitUntil: 'domcontentloaded', timeout: 35_000 })
    await page.waitForFunction(
      (selector, ready) => {
        const probe = window.klipmaticRealtimeProbe
        return probe?.subscribed && probe.pausedPolls > 0 &&
          (probe.observations.ownerJoins > 0 || probe.observations.ownerRefreshes > 0) &&
          document.querySelector(selector) && !document.querySelector(ready)
      },
      wait, layerSelector, readySelector,
    )
    await page.waitForNetworkIdle({ idleTime: 300, timeout: 10_000 })

    report.stage = 'worker_completion'
    await completeInWorker(jobId)
    const [finished] = await db`select status, error_code, progress from jobs where id=${jobId}`
    if (finished?.status !== 'done' || finished.progress !== 100) {
      if (/^[A-Z0-9_]+$/.test(finished?.error_code ?? '')) report.worker_error_code = finished.error_code
      throw new Error('The staged worker job did not complete.')
    }

    report.stage = 'terminal_event'
    await page.waitForFunction(() => window.klipmaticRealtimeProbe?.terminal, wait)
    if (!await page.$(layerSelector) || await page.$(readySelector)) {
      throw new Error('The editor changed before the matching event was delivered.')
    }

    report.stage = 'editor_refresh'
    const scenePath = '/api/hyperframes/projects/' + fixture.projectId + '/revisions/' + fixture.revisionId + '/layers'
    await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === scenePath &&
        response.request().method() === 'GET' && response.ok(), { timeout: 20_000 }),
      page.evaluate(() => window.klipmaticRealtimeProbe.release()),
    ])
    await page.waitForSelector(readySelector, { visible: true, timeout: 20_000 })
    report.stage = 'editor_ready'
    report.status = 'passed'
  } catch (error) {
    if (page && ownerId) {
      report.socket = await page.evaluate(() => ({
        ...window.klipmaticRealtimeProbe?.observations,
        hasAuthCookie: /(?:^|;\s*)klipmatic-auth(?:\.\d+)?=/.test(document.cookie),
      })).catch(() => undefined)
      report.replication = await replicationEvidence(db, ownerId, report.job_id).catch(() => undefined)
      process.stderr.write('Realtime diagnostics ' + JSON.stringify({ socket: report.socket, replication: report.replication }) + '\n')
    }
    process.stderr.write('Realtime fixture failed during ' + report.stage + ' (' + error.name + ').\n')
    process.exitCode = 1
  } finally {
    try {
      await browser?.close()
      await db?.end({ timeout: 3 })
    } finally {
      closeProxy?.()
      report.duration_ms = Math.round(performance.now() - started)
      process.stdout.write(JSON.stringify(report) + '\n')
    }
  }
}

if (import.meta.main) await run()
