import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Sql } from 'postgres'
import { freshDb, makeUser } from '../../../packages/db/test/helpers'
import { createComposition, makeLayer } from '../../../packages/hyperframes/src/layers'
import { beginBrowserLayerExport, browserLayerExportStatus, retryBrowserLayerExport, updateBrowserLayerLease } from '../lib/hyperframes/browserLayerExports'
import { createBlankLayerScene } from '../lib/hyperframes/layers'
import { createHyperframeProject } from '../lib/hyperframes/projects'
import { DEFAULT_DRAFT } from '../lib/hyperframes/types'

let sql: Sql
beforeAll(async () => { sql = await freshDb() }, 120_000)
afterAll(async () => { await sql?.end() })

test('a new tab retries the frozen unsaved edit after the original lease expires', async () => {
  const owner = await makeUser(sql, 'browser-owner@example.test')
  const visitor = await makeUser(sql, 'browser-visitor@example.test')
  const { projectId } = await createHyperframeProject(sql, owner, randomUUID())
  const { revisionId } = await createBlankLayerScene(sql, owner, projectId, DEFAULT_DRAFT, randomUUID())
  const document = { ...createComposition(DEFAULT_DRAFT.output), layers: [makeLayer('text', 'headline', 0, 90)] }
  const request = { requestKey: randomUUID(), document }
  const first = await beginBrowserLayerExport(sql, owner, projectId, revisionId, request)
  expect(first.state).toBe('claimed')
  if (first.state !== 'claimed') throw new Error('Missing first claim')
  expect(await beginBrowserLayerExport(sql, owner, projectId, revisionId, request)).toMatchObject({ leaseId: first.leaseId })
  const second = await beginBrowserLayerExport(sql, owner, projectId, revisionId, { ...request, requestKey: randomUUID() })
  expect(second).toMatchObject({ state: 'active', exportId: first.exportId })
  expect(second).not.toHaveProperty('leaseId')
  await sql`update hyperframe_exports set browser_lease_expires_at=now()-interval '1 second' where id=${first.exportId}`
  const retry = await retryBrowserLayerExport(sql, owner, projectId, first.exportId, randomUUID())
  expect(retry).toMatchObject({ state: 'claimed', document: { layers: [{ end: 90 }] } })
  expect(retry).not.toMatchObject({ leaseId: first.leaseId })
  await expect(updateBrowserLayerLease(sql, owner, projectId, first.exportId, first.leaseId, 'renew')).rejects.toMatchObject({ code: 'EXPORT_LEASE_LOST' })
  await expect(browserLayerExportStatus(sql, visitor, projectId, first.exportId)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(await sql`select type from jobs where project_id=${projectId}`).toEqual([])
})
