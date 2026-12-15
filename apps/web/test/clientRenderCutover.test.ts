import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Sql } from 'postgres'
import { freshDb, makeUser } from '../../../packages/db/test/helpers'
import { createComposition, makeLayer } from '../../../packages/hyperframes/src/layers'
import { retryBrowserLayerExport } from '../lib/hyperframes/browserLayerExports'
import { createBlankLayerScene } from '../lib/hyperframes/layers'
import { createHyperframeProject } from '../lib/hyperframes/projects'
import { createLegacyEditableCopy } from '../lib/hyperframes/revisions'
import { DEFAULT_DRAFT } from '../lib/hyperframes/types'

let sql: Sql
beforeAll(async () => { sql = await freshDb('0011') }, 120_000)
afterAll(async () => { await sql?.end() })

test('an older HTML project can create a new editable revision from the saved inputs', async () => {
  const owner = await makeUser(sql, 'legacy-copy@example.test')
  const visitor = await makeUser(sql, 'legacy-visitor@example.test')
  const { projectId } = await createHyperframeProject(sql, owner, randomUUID())
  const legacyId = randomUUID()
  const assetId = randomUUID()
  const input = { ...DEFAULT_DRAFT, prompt: 'Saved legacy scene', assetIds: [assetId] }
  await sql`insert into media_assets (id,user_id,project_id,source,media_type,status,name,storage_key,mime_type,bytes,width,height,expires_at)
    values (${assetId},${owner},${projectId},'upload','image','ready','logo','upload-image','image/png',100,50,50,now()+interval '1 hour')`
  await sql`insert into hyperframe_revisions (id,project_id,number,input,source_status) values (${legacyId},${projectId},1,${sql.json(JSON.parse(JSON.stringify(input)))},'validating')`
  await sql`insert into hyperframe_revision_inputs (project_id,revision_id,asset_id,path,mime_type,snapshot_key,sha256,bytes)
    values (${projectId},${legacyId},${assetId},${`assets/${assetId}.png`},'image/png','snapshot-image',${'a'.repeat(64)},100)`
  const requestKey = randomUUID()
  const copy = await createLegacyEditableCopy(sql, owner, projectId, legacyId, requestKey)
  expect(copy).toMatchObject({ layered: true })
  expect(copy.revisionId).not.toBe(legacyId)
  expect(await createLegacyEditableCopy(sql, owner, projectId, legacyId, requestKey)).toEqual(copy)
  expect(await sql`select snapshot_key from hyperframe_revision_inputs where revision_id=${copy.revisionId}`).toEqual([{ snapshot_key: 'snapshot-image' }])
  expect(await sql`select type from jobs where project_id=${projectId}`).toEqual([{ type: 'hyperframes_layers' }])
  await expect(createLegacyEditableCopy(sql, visitor, projectId, legacyId, randomUUID())).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('cutover preserves unfinished snapshots and rejects old render writers', async () => {
  const owner = await makeUser(sql, 'legacy-retire@example.test')
  const { projectId } = await createHyperframeProject(sql, owner, randomUUID())
  const { revisionId } = await createBlankLayerScene(sql, owner, projectId, DEFAULT_DRAFT, randomUUID())
  const exportId = randomUUID()
  const publishedId = randomUUID()
  const snapshot = {
    ...createComposition(DEFAULT_DRAFT.output),
    layers: [{ ...makeLayer('text', 'title', 0, 173), text: 'Unsaved title' }],
  }
  const json = sql.json(JSON.parse(JSON.stringify(snapshot)))
  await sql`insert into hyperframe_exports (id,project_id,user_id,revision_id,kind,label,snapshot,content_hash,status)
    values (${exportId},${projectId},${owner},${revisionId},'layers','Original',${json},${'b'.repeat(64)},'queued')`
  await sql`insert into hyperframe_exports (id,project_id,user_id,revision_id,kind,label,snapshot,content_hash,status,video_key,bytes,sha256,probe,completed_at)
    values (${publishedId},${projectId},${owner},${revisionId},'layers','Published',${json},${'a'.repeat(64)},'ready','published.mp4',12,${'c'.repeat(64)},'{}',now())`
  const job = { export_id: exportId, attempt: 1 }
  await sql`insert into jobs (type,payload,project_id,user_id,status) values ('hyperframes_export',${sql.json(job)},${projectId},${owner},'running')`
  const migration = readFileSync(new URL('../../../packages/db/migrations/0011_client_render_cutover.sql', import.meta.url), 'utf8')
  await expect(sql.begin(tx => tx.unsafe(migration))).rejects.toThrow(/running/i)
  await sql`update jobs set status='queued' where project_id=${projectId}`
  await sql.begin(tx => tx.unsafe(migration))
  expect((await sql`select snapshot,status,browser_layer_export from hyperframe_exports where id=${exportId}`)[0])
    .toEqual({ snapshot, status: 'failed', browser_layer_export: true })
  expect(await sql`select status from jobs where project_id=${projectId}`).toEqual([{ status: 'failed' }])
  expect(await sql`select video_key,sha256,browser_layer_export from hyperframe_exports where id=${publishedId}`)
    .toEqual([{ video_key: 'published.mp4', sha256: 'c'.repeat(64), browser_layer_export: false }])
  expect(await retryBrowserLayerExport(sql, owner, projectId, exportId, randomUUID()))
    .toMatchObject({ state: 'claimed', document: snapshot })
  await expect(sql`insert into jobs (type,payload,project_id,user_id) values ('hyperframes_export',${sql.json({ ...job, attempt: 2 })},${projectId},${owner})`).rejects.toThrow(/jobs_no_server_final_render/)
  await expect(sql`update jobs set status='queued' where project_id=${projectId}`).rejects.toThrow(/jobs_no_server_final_render/)
})
