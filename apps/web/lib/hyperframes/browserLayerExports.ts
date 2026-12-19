import { createHash, randomUUID } from 'node:crypto'
import type { Sql, TransactionSql } from 'postgres'
import type { Composition } from '../../../../packages/hyperframes/src/layers'
import { BROWSER_LAYER_MAX_BYTES, type BeginLayerExport, type BrowserLayerClaim, type BrowserLayerLease,
  type BrowserLayerStatus, type BrowserLayerUploadInput } from './browserExportTypes'
import { HyperframeError, notFound, requireId } from './errors'
import { authorizeLayerImages, validComposition } from './layers'
import { lockProject } from './projects'
import { finishRequest, reserveRequest } from './requests'

type Db = Sql | TransactionSql
const snapshotHash = (document: Composition) => createHash('sha256').update(JSON.stringify(document)).digest('hex')

export async function ownedLayerExport(sql: Db, userId: string, projectId: string, exportId: string, lock = false) {
  requireId(projectId)
  requireId(exportId)
  const [row] = await sql`select e.*,e.browser_lease_expires_at > now() as lease_active
    from hyperframe_exports e join projects p on p.id=e.project_id
    where e.id=${exportId} and e.project_id=${projectId} and e.user_id=${userId} and p.user_id=${userId}
      and e.kind='layers' ${lock ? sql`for update of e` : sql``}`
  if (!row) notFound()
  return row
}

type ExportRow = Awaited<ReturnType<typeof ownedLayerExport>>

function status(row: ExportRow): BrowserLayerStatus {
  const base = { exportId: String(row.id), revisionId: String(row.revision_id) }
  if (row.status === 'ready') {
    const path = `/api/hyperframes/projects/${row.project_id}/exports/${row.id}`
    return { ...base, state: 'ready', videoUrl: path + '/video', downloadUrl: path + '/download' }
  }
  if ((row.browser_layer_export && row.lease_active) || (!row.browser_layer_export && row.status !== 'failed')) {
    return { ...base, state: 'active', expiresAt: row.browser_lease_expires_at ? new Date(row.browser_lease_expires_at).toISOString() : null }
  }
  return { ...base, state: 'retryable' }
}

export function requireExportLease(row: ExportRow, leaseId: string) {
  requireId(leaseId)
  if (!row.browser_layer_export || row.browser_lease_id !== leaseId || !row.lease_active ||
      !['rendering', 'uploading'].includes(String(row.status))) {
    throw new HyperframeError('EXPORT_LEASE_LOST', 'This render attempt has ended. Retry to continue.', 409)
  }
}

type ResumeUpload = Omit<BrowserLayerUploadInput, 'leaseId'> & { leaseId?: string }

function requireUploadFile(input: unknown): asserts input is ResumeUpload {
  const fields = input as Partial<BrowserLayerUploadInput> | null
  if (!fields || typeof fields.bytes !== 'number' || !Number.isSafeInteger(fields.bytes) || fields.bytes < 12 || fields.bytes > BROWSER_LAYER_MAX_BYTES ||
      typeof fields.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(fields.sha256)) {
    throw new HyperframeError('INVALID_EXPORT', 'Invalid MP4 size or checksum.')
  }
  if (fields.leaseId !== undefined) requireId(fields.leaseId)
}

export function requireBrowserLayerUpload(input: unknown): asserts input is BrowserLayerUploadInput {
  requireUploadFile(input)
  requireId(input.leaseId)
}

function lease(row: ExportRow): BrowserLayerLease {
  return { state: 'claimed', exportId: String(row.id), revisionId: String(row.revision_id), leaseId: String(row.browser_lease_id),
    expiresAt: new Date(row.browser_lease_expires_at).toISOString() }
}

async function claimed(tx: TransactionSql, row: ExportRow, userId: string): Promise<BrowserLayerClaim> {
  const document = validComposition(row.snapshot)
  const ids = new Set(document.layers.flatMap(layer => layer.kind === 'image' && layer.assetId ? [layer.assetId] : []))
  const images = await authorizeLayerImages(tx as unknown as Sql, userId, String(row.project_id), String(row.revision_id), document)
  return { ...lease(row), document,
    images: Object.fromEntries(images.filter(image => ids.has(image.assetId)).map(image => [image.assetId,
      `/api/hyperframes/projects/${row.project_id}/revisions/${row.revision_id}/layers/assets/${image.assetId}`])) }
}

async function claim(tx: TransactionSql, row: ExportRow, userId: string, receiptId: string): Promise<BrowserLayerClaim> {
  const current = status(row)
  if (current.state !== 'retryable') {
    await finishRequest(tx, receiptId, String(row.project_id), { exportId: row.id })
    return current
  }
  const leaseId = randomUUID()
  const [updated] = await tx`update hyperframe_exports set browser_layer_export=true,browser_lease_id=${leaseId},
    browser_lease_expires_at=now()+interval '120 seconds',attempt=attempt+1,status='rendering',error_message=null,
    staging_key=null,bytes=null,sha256=null where id=${row.id} returning *`
  await finishRequest(tx, receiptId, String(row.project_id), { exportId: row.id, leaseId })
  return claimed(tx, updated!, userId)
}

async function replay(tx: TransactionSql, userId: string, projectId: string, receipt: { exportId: string; leaseId?: string }) {
  const row = await ownedLayerExport(tx, userId, projectId, receipt.exportId, true)
  return receipt.leaseId && row.browser_lease_id === receipt.leaseId && row.lease_active && row.status !== 'ready'
    ? claimed(tx, row, userId) : status(row)
}

export async function beginBrowserLayerExport(sql: Sql, userId: string, projectId: string, revisionId: string, input: BeginLayerExport): Promise<BrowserLayerClaim> {
  requireId(revisionId)
  const scene = validComposition(input.document)
  const groups = new Map(scene.groups.map(group => [group.id, group]))
  if (!scene.layers.some(layer => {
    const group = layer.groupId ? groups.get(layer.groupId) : undefined
    return layer.kind !== 'effect' && layer.kind !== 'sound' && !layer.hidden && (layer.kind !== 'image' || layer.assetId) &&
      (!group || (!group.hidden && layer.start < group.end && group.start < layer.end))
  })) throw new HyperframeError('EMPTY_TIMELINE', 'Add a ready layer before rendering.')
  const digest = snapshotHash(scene)
  return sql.begin(async tx => {
    const receipt = await reserveRequest(tx, userId, input.requestKey, 'browser-render-layers', { projectId, revisionId, digest })
    await lockProject(tx, userId, projectId)
    if (receipt.result) return replay(tx, userId, projectId, receipt.result)
    const [revision] = await tx`select s.document,r.number from hyperframe_layer_scenes s join hyperframe_revisions r on r.id=s.revision_id
      where s.project_id=${projectId} and s.revision_id=${revisionId}`
    if (!revision) notFound()
    if (JSON.stringify(validComposition(revision.document).output) !== JSON.stringify(scene.output)) throw new HyperframeError('OUTPUT_CHANGED', 'Export settings must match the project.')
    await authorizeLayerImages(tx as unknown as Sql, userId, projectId, revisionId, scene)
    const [existing] = await tx`select id from hyperframe_exports where revision_id=${revisionId} and kind='layers' and content_hash=${digest}`
    const exportId = existing ? String(existing.id) : randomUUID()
    if (!existing) await tx`insert into hyperframe_exports
      (id,project_id,user_id,revision_id,kind,label,snapshot,content_hash,status,browser_layer_export)
      values (${exportId},${projectId},${userId},${revisionId},'layers',${'Version ' + revision.number},
        ${tx.json(JSON.parse(JSON.stringify(scene)))},${digest},'failed',true)`
    return claim(tx, await ownedLayerExport(tx, userId, projectId, exportId, true), userId, receipt.id)
  }) as Promise<BrowserLayerClaim>
}

export async function retryBrowserLayerExport(sql: Sql, userId: string, projectId: string, exportId: string, requestKey: string): Promise<BrowserLayerClaim> {
  return sql.begin(async tx => {
    const receipt = await reserveRequest(tx, userId, requestKey, 'retry-browser-render', { projectId, exportId })
    await lockProject(tx, userId, projectId)
    if (receipt.result) return replay(tx, userId, projectId, receipt.result)
    return claim(tx, await ownedLayerExport(tx, userId, projectId, exportId, true), userId, receipt.id)
  }) as Promise<BrowserLayerClaim>
}

export async function browserLayerExportStatus(sql: Sql, userId: string, projectId: string, exportId: string): Promise<BrowserLayerStatus> {
  return status(await ownedLayerExport(sql, userId, projectId, exportId))
}

export async function resumeBrowserLayerSave(sql: Sql, userId: string, projectId: string, exportId: string, requestKey: string,
  input: unknown): Promise<BrowserLayerLease | BrowserLayerStatus> {
  requireUploadFile(input)
  return sql.begin(async tx => {
    const receipt = await reserveRequest(tx, userId, requestKey, 'resume-browser-save', {
      projectId, exportId, leaseId: input.leaseId ?? null, sha256: input.sha256, bytes: input.bytes,
    })
    await lockProject(tx, userId, projectId)
    const row = await ownedLayerExport(tx, userId, projectId, exportId, true)
    if (row.status === 'ready' || !row.browser_layer_export) return status(row)

    const replaying = row.lease_active && row.browser_lease_id === receipt.result?.leaseId
    if (row.lease_active && !replaying && row.browser_lease_id !== input.leaseId) return status(row)
    const sameFile = row.sha256 === input.sha256 && Number(row.bytes) === input.bytes
    if (row.lease_active && row.staging_key && !sameFile) {
      throw new HyperframeError('EXPORT_INTEGRITY', 'The MP4 does not match the current upload.', 409)
    }

    const leaseId = replaying ? String(row.browser_lease_id) : randomUUID()
    const staging = sameFile ? row.staging_key : null
    const nextStatus = staging ? 'uploading' : 'rendering'
    const [updated] = await tx`update hyperframe_exports set browser_lease_id=${leaseId},
      browser_lease_expires_at=now()+interval '120 seconds',attempt=attempt+${replaying ? 0 : 1},
      status=${nextStatus},error_message=null,staging_key=${staging},bytes=${input.bytes},sha256=${input.sha256}
      where id=${exportId} returning *`
    await finishRequest(tx, receipt.id, projectId, { exportId, leaseId })
    return lease(updated!)
  }) as Promise<BrowserLayerLease | BrowserLayerStatus>
}

export async function updateBrowserLayerLease(sql: Sql, userId: string, projectId: string, exportId: string, leaseId: string,
  action: 'renew' | 'cancel'): Promise<BrowserLayerStatus> {
  return sql.begin(async tx => {
    const row = await ownedLayerExport(tx, userId, projectId, exportId, true)
    if (row.status === 'ready') return status(row)
    requireExportLease(row, leaseId)
    if (action === 'cancel') {
      await tx`update hyperframe_exports set browser_lease_id=null,browser_lease_expires_at=null,status='failed',
        error_message='Render canceled.' where id=${exportId}`
      return { state: 'retryable', exportId, revisionId: String(row.revision_id) }
    }
    const [renewed] = await tx`update hyperframe_exports set browser_lease_expires_at=now()+interval '120 seconds'
      where id=${exportId} returning browser_lease_expires_at`
    return { state: 'active', exportId, revisionId: String(row.revision_id), expiresAt: new Date(renewed!.browser_lease_expires_at).toISOString() }
  }) as Promise<BrowserLayerStatus>
}
