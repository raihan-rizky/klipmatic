import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type postgres from 'postgres'
import { asUser, freshDb, makeUser } from '../../../packages/db/test/helpers'
import { createHyperframeProject } from '../lib/hyperframes/projects'
import { submitHyperframeRevision } from '../lib/hyperframes/revisions'
import { createBlankLayerScene, forkLayerScene, getLayerScene, promptLayer } from '../lib/hyperframes/layers'
import { DEFAULT_DRAFT } from '../lib/hyperframes/types'
import { isOperator, readOperator, savePolicy, acknowledge } from '../lib/generation/operator'
import { allowance } from '../lib/generation/allowance'
import { networkAdmission, tierFor } from '../lib/generation/access'
import { createMediaUpload } from '../lib/mediaAssets'
import { asCreator } from '../lib/generation/creator'

let sql: postgres.Sql
let owner: string
beforeAll(async () => {
  sql = await freshDb()
  await sql`alter table auth.users add column if not exists is_anonymous boolean default false`
  owner = await makeUser(sql, 'operator@example.test')
}, 120000)
afterAll(async () => { await sql?.end() })

test('operator requires both private bindings and a permanent confirmed identity', () => {
  const user = { id: owner, email: 'operator@example.test', email_confirmed_at: 'today', is_anonymous: false }
  const env = { KLIPMATIC_OPERATOR_EMAIL: ' OPERATOR@example.test ', KLIPMATIC_OPERATOR_USER_ID: owner }
  expect(isOperator(user, env)).toBe(true)
  for (const changed of [{ id: randomUUID() }, { email: 'operator+alias@example.test' }, { is_anonymous: true },
    { email_confirmed_at: undefined }, { email: 'member@example.test', user_metadata: { role: 'admin' } }]) {
    expect(isOperator({ ...user, ...changed }, env)).toBe(false)
  }
  expect(isOperator(null, env)).toBe(false)
  expect(isOperator(user, {})).toBe(false)
})

async function prepare(userId: string) {
  const { projectId } = await createHyperframeProject(sql, userId, randomUUID())
  const submission = { draft: { ...DEFAULT_DRAFT, prompt: 'Show a bird' }, expectedVersion: 0, requestKey: randomUUID() }
  return () => submitHyperframeRevision(sql, userId, projectId, submission)
}

async function finish(revisionId: string, status = 'done') {
  await sql`update hyperframe_layer_runs set status=${status} where revision_id=${revisionId} and status='queued'`
}

test('one identity gets three, then two more on conversion, even across delete and replay', async () => {
  const guest = await makeUser(sql, 'new@example.test')
  await sql`update auth.users set is_anonymous=true where id=${guest}`
  for (let i = 0; i < 3; i++) {
    const start = await prepare(guest)
    const result = await start()
    await finish(result.revisionId)
    expect(await start()).toEqual(result)
  }
  const next = await prepare(guest)
  await expect(next()).rejects.toThrow('PERSONAL_LIMIT')
  await sql`delete from projects where user_id=${guest} and id in (select project_id from hyperframe_revisions)`
  await sql`update auth.users set is_anonymous=false where id=${guest}`
  expect((await allowance(sql, guest)).left).toBe(2)
  await finish((await next()).revisionId)
  await finish((await (await prepare(guest))()).revisionId)
  await expect((await prepare(guest))()).rejects.toThrow('PERSONAL_LIMIT')
}, 30000)

test('blank timeline and fork share first generation, edits and token holds', async () => {
  const guest = await makeUser(sql, 'blank@example.test')
  await sql`update auth.users set is_anonymous=true where id=${guest}`
  const { projectId } = await createHyperframeProject(sql, guest, randomUUID())
  const { revisionId } = await createBlankLayerScene(sql, guest, projectId, DEFAULT_DRAFT, randomUUID())
  const { document } = await getLayerScene(sql, guest, projectId, revisionId)
  const fork = await forkLayerScene(sql, guest, projectId, revisionId, { document, requestKey: randomUUID() })
  const prompt = (id: string) => promptLayer(sql, guest, projectId, id, { requestKey: randomUUID(), kind: 'text', prompt: 'Headline' })
  await prompt(revisionId)
  await expect(prompt(fork.revisionId)).rejects.toThrow('VIDEO_PENDING')
  await finish(revisionId)
  await prompt(fork.revisionId)
  await expect(prompt(revisionId)).rejects.toThrow('EDIT_LIMIT')
  await finish(fork.revisionId)
  expect(await allowance(sql, guest, revisionId)).toMatchObject({ left: 2, editsLeft: 0, tokensLeft: 1000000 })
})

test('shared pool serializes the last slot, releases failures and alerts once', async () => {
  const seed = async (goal: number) => sql`insert into generation_usage(run_id,owner_id,origin,period,is_video,status,version,token_limit)
    select gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),generation_period(),true,'done',1,1000000
    from generate_series(1,${goal}::int-(select count(*)::int from generation_usage where is_video and status='done'))`
  await seed(99)
  const a = await prepare(owner)
  const b = await prepare(await makeUser(sql, 'other@example.test'))
  const results = await Promise.all([a(), b()])
  await Promise.all(results.map(r => finish(r.revisionId)))
  const state = await readOperator(sql)
  expect(state.completed).toBe(101)
  expect(state.alerts).toHaveLength(1)
  await acknowledge(sql, state.alerts[0]!.id)
  await seed(199)
  const c = await prepare(owner)
  const d = await prepare(await makeUser(sql, 'last@example.test'))
  const racing = await Promise.allSettled([c(), d()])
  const winner = racing.find(r => r.status === 'fulfilled')
  expect(racing.filter(r => r.status === 'fulfilled')).toHaveLength(1)
  if (winner?.status !== 'fulfilled') throw Error('missing reservation')
  await finish(winner.value.revisionId, 'failed')
  await finish((await (racing[0]!.status === 'rejected' ? c : d)()).revisionId)
  await expect((await prepare(owner))()).rejects.toThrow('POOL_FULL')
  const changes = { ...state.settings, cap: 220 }
  const saves = await Promise.allSettled([savePolicy(sql, owner, state.version, changes), savePolicy(sql, owner, state.version, changes)])
  expect(saves.filter(s => s.status === 'fulfilled')).toHaveLength(1)
  const after = await readOperator(sql)
  expect(after.completed).toBe(200)
  expect(after.alerts).toHaveLength(0)
  expect(after.history).toHaveLength(1)
  for (const bad of [{ cap: 0 }, { threshold: 300 }, { resetDay: 29 }, { zone: 'No/Zone' }, { role: 'admin' }]) {
    await expect(savePolicy(sql, owner, after.version, { ...changes, ...bad })).rejects.toThrow()
  }
  await expect(asUser(sql, owner, tx => tx`select generation_period()`)).rejects.toThrow()
  expect(await asUser(sql, owner, tx => tx`select * from generation_policy`)).toHaveLength(0)
}, 30000)

test('new limits apply on save, retries respect the same token balance, schedule moves at the boundary', async () => {
  const user = await makeUser(sql, 'schedule@example.test')
  const { revisionId } = await (await prepare(user))()
  await sql`update generation_periods set proxy_bytes=1024 where starts=generation_period()`
  const before = await readOperator(sql)
  expect(before.proxyBytes).toBe(1024)
  const updated = { ...before.settings, threshold: 150, resetDay: 16, zone: 'Asia/Makassar', concurrency: 1,
    warmup: 0, networkBurst: 1, registered: { ...before.settings.registered, tokens: 6000 } }
  await savePolicy(sql, owner, before.version, updated)
  expect(await tierFor(sql, false)).toMatchObject({ tokens: 6000 })
  const req = new Request('https://example.test', { headers: { 'x-klipmatic-client': '127.0.0.1' } })
  expect(await networkAdmission(sql, req, 'networkBurst')).toBe(true)
  expect(await networkAdmission(sql, req, 'networkBurst')).toBe(false)
  expect((await sql`select worker_job_limit('hyperframes_layers') as n`)[0]!.n).toBe(1)
  const during = await readOperator(sql)
  expect(during.ends).toEqual(before.ends)
  expect(during.alerts).toHaveLength(1)
  await sql`update generation_periods set starts=now()-interval '30 days',
    ends=date_trunc('second',now())-interval '1 second'+interval '123456 microseconds'`
  const rollover = await allowance(sql, user)
  expect(rollover.left).toBe(5)
  expect((await readOperator(sql)).proxyBytes).toBe(0)
  await finish(revisionId)
  expect((await readOperator(sql)).completed).toBe(0)
  const [previous] = await sql`select period,status from generation_usage where owner_id=${user}`
  expect(previous!.status).toBe('done')
  const [next] = await sql`select extract(day from ends at time zone zone)::int as day from generation_periods order by starts desc limit 1`
  expect(next!.day).toBe(16)
  const [revision] = await sql`select project_id from hyperframe_revisions where id=${revisionId}`
  const edit = () => promptLayer(sql, user, revision!.project_id, revisionId, { requestKey: randomUUID(), kind: 'text', prompt: 'Move' })
  await sql`update hyperframe_layer_scenes set state='ready' where revision_id=${revisionId}`
  await sql`update hyperframe_projects set active_revision_id=null where project_id=${revision!.project_id}`
  await edit()
  await sql`insert into generation_calls(run_id,tokens) select run_id,6000 from generation_usage where owner_id=${user} and not is_video`
  await finish(revisionId,'failed')
  await expect(edit()).rejects.toThrow('TOKEN_LIMIT')
  expect((await allowance(sql,user,revisionId)).tokensLeft).toBe(0)
}, 30000)

test('shared storage includes simultaneous reservations across guest projects', async () => {
  const current = await readOperator(sql)
  await savePolicy(sql, owner, current.version, { ...current.settings, projectMiB: 1, userMiB: 1, sharedMiB: 1 })
  const users = await Promise.all(['one','two'].map(n => makeUser(sql, n+'@space.test')))
  const storage = {
    async signedPut() { return 'fixture' },
    async head() { return { bytes: 0, contentType: null } },
    async delete() {},
  }
  const create = async (id: string) => {
    await sql`update auth.users set is_anonymous=true where id=${id}`
    const { projectId } = await createHyperframeProject(sql,id,randomUUID())
    return createMediaUpload(sql, id, projectId, {
      mediaType: 'image', bytes: 800000, name: 'source.png', mimeType: 'image/png',
    }, storage)
  }
  const results = await Promise.allSettled(users.map(create))
  expect(results.filter(item => item.status==='fulfilled')).toHaveLength(1)
  expect(results.find(item => item.status==='rejected')).toMatchObject({ reason: { code: 'ASSET_QUOTA_EXCEEDED' } })
}, 30000)

test('only verified operator work bypasses all product limits and stays outside the public pool', async () => {
  const state = await readOperator(sql)
  const paused = { ...state.settings.registered, access: false, generate: false, manual: false, export: false,
    edit: false, videos: 1, edits: 1, tokens: 1, prompt: 1, images: 1, imageMiB: 1 }
  await savePolicy(sql, owner, state.version, { ...state.settings, registered: paused, generate: false,
    edit: false, cap: 1, threshold: 1, burst: 1 })
  const account = { id: owner, guest: false, operator: true, email: 'operator@example.test' }
  const submit = await prepare(owner)
  await expect(submit()).rejects.toThrow('ACTION_PAUSED')
  const { revisionId } = await asCreator(account, submit)
  await finish(revisionId)
  const [revision] = await sql`select project_id from hyperframe_revisions where id=${revisionId}`
  await sql`update hyperframe_layer_scenes set state='ready' where revision_id=${revisionId}`
  const edit = () => promptLayer(sql, owner, revision!.project_id, revisionId,
    { requestKey: randomUUID(), kind: 'text', prompt: 'Another headline' })
  for (let i = 0; i < 2; i++) {
    await asCreator(account, edit)
    await finish(revisionId)
  }
  const image = { name: 'large.png', bytes: 2000000, mimeType: 'image/png', mediaType: 'image' as const }
  await asCreator(account, () => createMediaUpload(sql, owner, revision!.project_id, image, {
    async signedPut() { return 'fixture' }, async head() { return { bytes: image.bytes, contentType: image.mimeType } }, async delete() {},
  }))
  const after = await readOperator(sql)
  expect(after.completed).toBe(state.completed)
  expect(after.operatorVideos).toBe(state.operatorVideos+1)
  expect(await allowance(sql, owner, revisionId, true)).toMatchObject({
    unlimited: true, full: false, tier: { export: true, access: true, manual: true, generate: true, edit: true },
  })
  await expect((await prepare(owner))()).rejects.toThrow('ACTION_PAUSED')
}, 30000)
