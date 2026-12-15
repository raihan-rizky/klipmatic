import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import type postgres from 'postgres'
import { freshDb, makeUser } from '../../../packages/db/test/helpers'
import { bundleHash, sha256 } from '../../../packages/hyperframes/src/server'
import { validateBundle } from '../../../packages/hyperframes/src/bundle'
import { claimRenderJob, expireRenderJob, failRenderJob } from '../src/queue'
import { processHyperframeJob } from '../src/coordinator'
import { retryHyperframeRender } from '../../web/lib/hyperframes/revisions'
import { randomUUID } from 'node:crypto'

let sql: postgres.Sql
let user: string
const bundle = validateBundle({ version: 1, files: { 'index.html': '<html>fixture</html>' }, assets: [], output: { width: 1080, height: 1080, fps: 30, duration: 10 } })
const hash = bundleHash(bundle)
const poster = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6VQAAAAASUVORK5CYII=', 'base64')
const video = Buffer.from('000000186674797069736f6d0000020069736f6d69736f32', 'hex')

beforeAll(async () => { sql = await freshDb('0011'); user = await makeUser(sql, 'hf-worker@example.test') }, 120_000)
afterAll(async () => { await sql?.end() })

async function setup() {
  const [project] = await sql`insert into projects (user_id, kind, title) values (${user}, 'hyperframes', 'Motion') returning id`
  const projectId = String(project!.id)
  await sql`insert into hyperframe_projects (project_id) values (${projectId})`
  const [revision] = await sql`insert into hyperframe_revisions (project_id, number, input, source_status) values (${projectId}, 1, ${sql.json({ output: { ...bundle.output } })}, 'validating') returning id`
  const id = String(revision!.id)
  const key = `hyperframes/${user}/${projectId}/${id}/source/${hash}.json`
  await sql`update hyperframe_revisions set candidate_key = ${key}, candidate_hash = ${hash} where id = ${id}`
  await sql`update hyperframe_projects set active_revision_id = ${id} where project_id = ${projectId}`
  await sql`insert into jobs (type, payload, user_id, project_id) values ('hyperframes_render', ${sql.json({ revision_id: id, stage_key: `candidate-${hash}`, candidate_hash: hash, bundle_key: key })}, ${user}, ${projectId})`
  const objects = new Map([[key, Buffer.from(JSON.stringify(bundle))]])
  const storage = { get: async (path: string) => objects.get(path)!, put: vi.fn(async (path: string, bytes: Uint8Array) => { objects.set(path, Buffer.from(bytes)) }), delete: async (path: string) => { objects.delete(path) } }
  const renderer = { run: vi.fn(async (_bundle: unknown, stage: string) => {
    if (stage === 'render') expect((await sql`select source_status from hyperframe_revisions where id = ${id}`)[0]!.source_status).toBe('ready')
    return { sourceHash: hash, resolvedStyle: { palette: ['rgb(0, 0, 0)'], fontFamilies: ['Inter'] }, poster: { base64: poster.toString('base64'), mimeType: 'image/png' as const }, ...(stage === 'render' ? { probe: { width: 1080, height: 1080, fps: 30, duration: 10, codec: 'h264', pixelFormat: 'yuv420p', hasAudio: false }, video: { base64: video.toString('base64'), sha256: sha256(video), bytes: video.length, mimeType: 'video/mp4' as const } } : {}) }
  }) }
  const job = (await claimRenderJob(sql, 'render-worker'))!
  return { id, projectId, job, dependencies: { storage, renderer }, objects }
}

test('validation seals the source and an explicit request publishes one ready asset', async () => {
  const { id, job, projectId, dependencies } = await setup()
  await processHyperframeJob(sql, job, dependencies)
  expect(dependencies.renderer.run.mock.calls.map(([, stage]) => stage)).toEqual(['validate'])
  expect(await sql`select id from media_assets where revision_id = ${id}`).toHaveLength(0)
  await retryHyperframeRender(sql, user, projectId, id, randomUUID())
  const render = (await claimRenderJob(sql, 'render-worker'))!
  await processHyperframeJob(sql, render, dependencies)
  const [revision] = await sql`select source_status, render_status from hyperframe_revisions where id = ${id}`
  expect(revision).toMatchObject({ source_status: 'ready', render_status: 'ready' })
  expect((await sql`select sha256 from media_assets where revision_id = ${id}`)[0]!.sha256).toBe(sha256(video))
  expect((await sql`select resolved_style from hyperframe_revisions where id = ${id}`)[0]!.resolved_style.fontFamilies).toEqual(['Inter'])
  await expect(sql`update hyperframe_revisions set resolved_style = '{}'::jsonb where id = ${id}`).rejects.toThrow('immutable')
  expect(await sql`select id from media_assets where revision_id = ${id}`).toHaveLength(1)
  expect((await sql`select active_revision_id from hyperframe_projects where project_id = ${projectId}`)[0]!.active_revision_id).toBeNull()
  await expect(processHyperframeJob(sql, render, dependencies)).rejects.toMatchObject({ code: 'LEASE_LOST' })
  expect(await sql`select id from media_assets where revision_id = ${id}`).toHaveLength(1)
}, 30_000)

test('failed preflight schedules one repair without publishing media', async () => {
  const { id, job, dependencies } = await setup()
  dependencies.renderer.run.mockRejectedValue(Object.assign(new Error('A required image is missing.'), { code: 'COMPOSITION_INVALID' }))
  await processHyperframeJob(sql, job, dependencies)
  expect((await sql`select source_status, repair_attempt from hyperframe_revisions where id = ${id}`)[0]).toMatchObject({ source_status: 'generating', repair_attempt: 1 })
  expect(await sql`select id from jobs where type = 'hyperframes_generate' and payload->>'revision_id' = ${id}`).toHaveLength(1)
  expect(await sql`select id from media_assets where revision_id = ${id}`).toHaveLength(0)
}, 30_000)

test('a replaced lease cannot publish a completed render', async () => {
  const { id, job, projectId, dependencies } = await setup()
  await processHyperframeJob(sql, job, dependencies)
  await retryHyperframeRender(sql, user, projectId, id, randomUUID())
  const render = (await claimRenderJob(sql, 'render-worker'))!
  const original = dependencies.renderer.run.getMockImplementation()!
  dependencies.renderer.run.mockImplementation(async (value, stage) => {
    const result = await original(value, stage)
    if (stage === 'render') await sql`update jobs set locked_by = 'replacement', attempts = attempts + 1 where id = ${render.id}`
    return result
  })
  await expect(processHyperframeJob(sql, render, dependencies)).rejects.toMatchObject({ code: 'LEASE_LOST' })
  expect(await sql`select id from media_assets where revision_id = ${id}`).toHaveLength(0)
}, 30_000)

test('a renderer transport timeout keeps the resource reserved during cleanup', async () => {
  const { job } = await setup()
  await sql`update jobs set worker_resource_key='cutoff-fixture' where id=${job.id}`
  const result = await expireRenderJob(sql, job, false, true)
  expect(result?.status).toBe('queued')
  const [row] = await sql`select worker_cleanup_until > clock_timestamp() as reserved,error_code
    from jobs where id=${job.id}`
  expect(row).toEqual({ reserved: true, error_code: 'JOB_EXECUTION_TIMEOUT' })
  expect(await expireRenderJob(sql, job, true, true)).toBeUndefined()
}, 30_000)

test('upload failure preserves validated source for a render-only retry', async () => {
  const { id, job, projectId, dependencies } = await setup()
  await processHyperframeJob(sql, job, dependencies)
  await retryHyperframeRender(sql, user, projectId, id, randomUUID())
  const render = (await claimRenderJob(sql, 'render-worker'))!
  const original = dependencies.storage.put.getMockImplementation()!
  dependencies.storage.put.mockImplementation(async (key, bytes) => { if (key.endsWith('.mp4')) throw new Error('Object storage unavailable'); return original(key, bytes) })
  await expect(processHyperframeJob(sql, render, dependencies)).rejects.toThrow('storage')
  await failRenderJob(sql, render, 'RENDER_FAILED')
  expect((await sql`select source_status, render_status from hyperframe_revisions where id = ${id}`)[0]).toMatchObject({ source_status: 'ready', render_status: 'failed' })
  expect((await sql`select active_revision_id from hyperframe_projects where project_id = ${projectId}`)[0]!.active_revision_id).toBeNull()
  expect(await sql`select id from media_assets where revision_id = ${id}`).toHaveLength(0)
}, 30_000)
