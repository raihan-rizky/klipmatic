import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type postgres from 'postgres'
import { freshDb, makeUser } from '../../../packages/db/test/helpers'
import { createHyperframeProject, getHyperframeProject, saveHyperframeDraft } from '../lib/hyperframes/projects'
import { submitHyperframeRevision, retryHyperframeGeneration, retryHyperframeRender } from '../lib/hyperframes/revisions'
import { DEFAULT_DRAFT } from '../lib/hyperframes/types'
import { createSourcePreview } from '../lib/hyperframes/preview'
import { deliverHyperframeArtifact } from '../lib/hyperframes/artifacts'
import { submissionReceipt } from '../lib/hyperframes/requests'

let sql: postgres.Sql
let user: string
let outsider: string
beforeAll(async () => { sql = await freshDb(); user = await makeUser(sql, 'hf-api@example.test'); outsider = await makeUser(sql, 'hf-outside@example.test') }, 120_000)
afterAll(async () => { await sql?.end() })

async function draftProject() {
  const { projectId } = await createHyperframeProject(sql, user, randomUUID())
  const draft = { ...DEFAULT_DRAFT, prompt: 'A coffee launch with bold animated type.' }
  await saveHyperframeDraft(sql, user, projectId, draft, 0)
  return { projectId, draft }
}

test('draft creation is deduplicated and never queues a paid request', async () => {
  const key = randomUUID()
  const first = await createHyperframeProject(sql, user, key)
  expect(await createHyperframeProject(sql, user, key)).toEqual(first)
  expect(await sql`select id from jobs where project_id = ${first.projectId}`).toHaveLength(0)
  await expect(getHyperframeProject(sql, outsider, first.projectId)).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('stale saves cannot overwrite a newer prompt', async () => {
  const { projectId, draft } = await draftProject()
  await expect(saveHyperframeDraft(sql, user, projectId, { ...draft, prompt: 'stale' }, 0)).rejects.toMatchObject({ code: 'DRAFT_CONFLICT' })
  expect((await getHyperframeProject(sql, user, projectId)).draft.prompt).toBe(draft.prompt)
})

test('preview and artifact access require the project owner', async () => {
  const { projectId, draft } = await draftProject()
  const { revisionId } = await submitHyperframeRevision(sql, user, projectId, { draft, expectedVersion: 1, requestKey: randomUUID() })
  await expect(createSourcePreview(sql, outsider, projectId, revisionId)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(deliverHyperframeArtifact(sql, outsider, projectId, revisionId, 'download', new Request('https://app.test/download'))).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('follow-up revisions retain their base revision starter snapshot', async () => {
  const { projectId, draft } = await draftProject()
  const frozen = { id: 'blockframe', version: 'frozen-version', guidance: 'Frozen palette and type.' }
  const [base] = await sql`insert into hyperframe_revisions (project_id, number, input, starter, source_status, source_key, source_hash, poster_key) values (${projectId}, 1, ${sql.json(JSON.parse(JSON.stringify({ ...draft, starterId: 'blockframe' })))}, ${sql.json(frozen)}, 'ready', 'source.json', ${'a'.repeat(64)}, 'poster.png') returning id`
  const { revisionId } = await submitHyperframeRevision(sql, user, projectId, { draft: { ...draft, starterId: 'blockframe', baseRevisionId: base!.id }, expectedVersion: 1, requestKey: randomUUID() })
  expect((await sql`select starter from hyperframe_revisions where id = ${revisionId}`)[0]!.starter).toEqual(frozen)
})

test('simultaneous submissions with the same key create one frozen revision and job', async () => {
  const { projectId, draft } = await draftProject()
  const input = { draft, expectedVersion: 1, requestKey: randomUUID() }
  const [a, b] = await Promise.all([submitHyperframeRevision(sql, user, projectId, input), submitHyperframeRevision(sql, user, projectId, input)])
  expect(a).toEqual(b)
  expect(await submissionReceipt(sql, user, projectId, input.requestKey)).toEqual(a)
  expect(await submissionReceipt(sql, outsider, projectId, input.requestKey)).toBeNull()
  expect(await submissionReceipt(sql, user, randomUUID(), input.requestKey)).toBeNull()
  expect(await submissionReceipt(sql, user, projectId, randomUUID())).toBeNull()
  expect(await sql`select id from hyperframe_revisions where project_id = ${projectId}`).toHaveLength(1)
  expect(await sql`select id from jobs where project_id = ${projectId}`).toHaveLength(1)
  await expect(submitHyperframeRevision(sql, user, projectId, { ...input, draft: { ...draft, prompt: 'Different charge' } })).rejects.toMatchObject({ code: 'REQUEST_CONFLICT' })
  await expect(submitHyperframeRevision(sql, user, projectId, { ...input, requestKey: randomUUID() })).rejects.toMatchObject({ code: 'PROJECT_BUSY' })
}, 30_000)

test('cross-owner submission and an unvalidated base revision are rejected', async () => {
  const { projectId, draft } = await draftProject()
  await expect(submitHyperframeRevision(sql, outsider, projectId, { draft, expectedVersion: 1, requestKey: randomUUID() })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  const [base] = await sql`insert into hyperframe_revisions (project_id, number, input) values (${projectId}, 1, '{}') returning id`
  await expect(submitHyperframeRevision(sql, user, projectId, { draft: { ...draft, baseRevisionId: base!.id }, expectedVersion: 1, requestKey: randomUUID() })).rejects.toMatchObject({ code: 'BASE_NOT_READY' })
})

test('frozen image inputs receive preparation holds and are checked before queuing', async () => {
  const { projectId, draft } = await draftProject()
  const [asset] = await sql`insert into media_assets (user_id, project_id, source, media_type, status, name, storage_key, mime_type, bytes, width, height, expires_at) values (${user}, ${projectId}, 'upload', 'image', 'ready', 'Coffee', 'uploads/coffee.png', 'image/png', 128, 64, 64, now() + interval '1 hour') returning id`
  const result = await submitHyperframeRevision(sql, user, projectId, { draft: { ...draft, assetIds: [asset!.id] }, expectedVersion: 1, requestKey: randomUUID() })
  const [held] = await sql`select hold_until > now() as held from hyperframe_revision_inputs where revision_id = ${result.revisionId}`
  expect(held!.held).toBe(true)
})

test('generation retry creates history while render retry requires sealed source', async () => {
  const { projectId, draft } = await draftProject()
  const first = await submitHyperframeRevision(sql, user, projectId, { draft, expectedVersion: 1, requestKey: randomUUID() })
  await sql`update hyperframe_revisions set source_status = 'failed', render_status = 'failed', error_code = 'LLM_BAD_OUTPUT' where id = ${first.revisionId}`
  await sql`update hyperframe_projects set active_revision_id = null where project_id = ${projectId}`
  await expect(retryHyperframeRender(sql, user, projectId, first.revisionId, randomUUID())).rejects.toMatchObject({ code: 'SOURCE_NOT_READY' })
  const retry = await retryHyperframeGeneration(sql, user, projectId, first.revisionId, randomUUID())
  expect(retry.revisionId).not.toBe(first.revisionId)
  const revisions = (await getHyperframeProject(sql, user, projectId)).revisions
  expect(revisions).toHaveLength(2)
  expect(revisions.find(rev => rev.id === first.revisionId)?.error?.code).toBe('LLM_BAD_OUTPUT')
  expect(revisions.find(rev => rev.id === retry.revisionId)?.input).toEqual(draft)
})
