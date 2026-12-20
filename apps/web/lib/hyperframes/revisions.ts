import { randomUUID } from 'node:crypto'
import type { Sql, TransactionSql } from 'postgres'
import { recoverOwnedWorkerJob } from '../workerJobs'
import { getStarter } from '../../../../packages/hyperframes/src/catalogue'
import { getGuidance } from '../../../../packages/hyperframes/src/guidance'
import { HyperframeError, notFound, requireId } from './errors'
import { startLayerGeneration, validComposition } from './layers'
import { lockProject } from './projects'
import { reserveRequest, finishRequest } from './requests'
import { validateDraft, requireVersion } from './validation'
import type { HyperframeDraft, SubmittedRevision, SubmitHyperframeInput } from './types'

async function ensureBase(tx: TransactionSql, projectId: string, id: string | null) {
  if (!id) return
  const [base] = await tx`select r.id from hyperframe_revisions r left join hyperframe_layer_scenes s on s.revision_id=r.id
    where r.id = ${id} and r.project_id = ${projectId} and (r.source_status = 'ready' or s.state = 'ready')`
  if (!base) throw new HyperframeError('BASE_NOT_READY', 'Choose a revision with validated source.')
}

async function insertRevision(tx: TransactionSql, userId: string, projectId: string, draft: HyperframeDraft, retryOf: string | null = null, frozenStarter?: unknown): Promise<SubmittedRevision> {
  const sourceId = draft.baseRevisionId
  const [source] = draft.generationMode === 'modules' && sourceId
    ? await tx`select document from hyperframe_layer_scenes where revision_id=${sourceId} and project_id=${projectId} for share` : []
  if (!source) await ensureBase(tx, projectId, sourceId)
  const carried = source ? validComposition(source.document) : undefined
  const carriedAssets = carried?.layers.flatMap(layer => layer.kind === 'image' && layer.assetId ? [layer.assetId] : []) ?? []
  const assetIds = [...new Set([...carriedAssets, ...draft.assetIds])]
  if (assetIds.length > 5) throw new HyperframeError('INVALID_INPUTS', 'Use up to five images, including images in the source timeline.')
  if (carried) draft = { ...draft, assetIds, output: carried.output }
  const [last] = await tx`select coalesce(max(number), 0) + 1 as number from hyperframe_revisions where project_id = ${projectId}`
  const revisionId = randomUUID()
  const style = getStarter(draft.starterId)
  const [parent] = draft.baseRevisionId ? await tx`select starter from hyperframe_revisions where id = ${draft.baseRevisionId} and project_id = ${projectId}` : []
  const inherited = parent && (parent.starter?.id ?? null) === draft.starterId ? parent.starter : undefined
  const starter = frozenStarter !== undefined ? frozenStarter : inherited !== undefined ? inherited : style ? { ...style, guidance: getGuidance(style.id) } : null
  await tx`insert into hyperframe_revisions (id, project_id, number, parent_revision_id, retry_of_revision_id, input, starter) values (${revisionId}, ${projectId}, ${last!.number}, ${draft.baseRevisionId}, ${retryOf}, ${tx.json(JSON.parse(JSON.stringify(draft)))}, ${starter ? tx.json(JSON.parse(JSON.stringify(starter))) : null})`
  if (retryOf) {
    const previousInputs = await tx`select * from hyperframe_revision_inputs where revision_id = ${retryOf} order by path`
    for (const item of previousInputs) {
      if (item.snapshot_key) {
        await tx`insert into hyperframe_revision_inputs (project_id, revision_id, asset_id, path, mime_type, snapshot_key, sha256, bytes, hold_until) values (${projectId}, ${revisionId}, ${item.asset_id}, ${item.path}, ${item.mime_type}, ${item.snapshot_key}, ${item.sha256}, ${item.bytes}, null)`
      } else {
        await holdInput(tx, userId, projectId, revisionId, String(item.asset_id), String(item.path))
      }
    }
  } else {
    for (let index = 0; index < draft.assetIds.length; index++) {
      const assetId = draft.assetIds[index]!
      const [saved] = draft.baseRevisionId ? await tx`select * from hyperframe_revision_inputs where revision_id = ${draft.baseRevisionId} and project_id = ${projectId} and asset_id = ${assetId} and snapshot_key is not null` : []
      if (saved) {
        await tx`insert into hyperframe_revision_inputs (project_id, revision_id, asset_id, path, mime_type, snapshot_key, sha256, bytes, hold_until) values (${projectId}, ${revisionId}, ${assetId}, ${saved.path}, ${saved.mime_type}, ${saved.snapshot_key}, ${saved.sha256}, ${saved.bytes}, null)`
      } else await holdInput(tx, userId, projectId, revisionId, assetId, `input-${index + 1}`)
    }
  }
  const jobId = await startLayerGeneration(tx, userId, projectId, revisionId, draft, carried)
  await tx`update hyperframe_projects set active_revision_id = ${revisionId}, selected_revision_id = ${revisionId}, updated_at = now() where project_id = ${projectId}`
  return { revisionId, jobId, layered: true }
}

async function holdInput(tx: TransactionSql, userId: string, projectId: string, revisionId: string, assetId: string, name: string): Promise<void> {
  requireId(assetId)
  const [asset] = await tx`select * from media_assets where id = ${assetId} and user_id = ${userId} and project_id = ${projectId} and source = 'upload' for update`
  if (!asset || asset.status !== 'ready' || asset.media_type !== 'image' || !['image/png','image/jpeg','image/webp'].includes(asset.mime_type) || Number(asset.bytes) > 10 * 1024 * 1024 || !asset.width || !asset.height || asset.width > 8192 || asset.height > 8192 || new Date(asset.expires_at).getTime() <= Date.now()) throw new HyperframeError('INPUT_NOT_READY', 'An image is missing, expired, or still processing. Choose a ready PNG, JPEG, or WebP image up to 10 MiB.')
  const extension = asset.mime_type === 'image/png' ? 'png' : asset.mime_type === 'image/webp' ? 'webp' : 'jpg'
  const path = name.startsWith('assets/') ? name : `assets/${assetId}.${extension}`
  await tx`insert into hyperframe_revision_inputs (project_id, revision_id, asset_id, path, mime_type) values (${projectId}, ${revisionId}, ${assetId}, ${path}, ${asset.mime_type})`
}

export async function submitHyperframeRevision(sql: Sql, userId: string, projectId: string, input: SubmitHyperframeInput): Promise<SubmittedRevision> {
  const draft = validateDraft(input.draft, true)
  requireVersion(input.expectedVersion)
  requireId(projectId)
  return sql.begin(async tx => {
    const request = await reserveRequest(tx, userId, input.requestKey, 'generate', { projectId, draft, expectedVersion: input.expectedVersion }, input.fundingId)
    const project = await lockProject(tx, userId, projectId)
    if (request.result) return request.result
    if (project.active_revision_id) throw new HyperframeError('PROJECT_BUSY', 'This project is already generating a revision.', 409)
    if (project.draft_version !== input.expectedVersion) throw new HyperframeError('DRAFT_CONFLICT', 'This draft changed in another tab. Reload it before generating.', 409)
    const result = await insertRevision(tx, userId, projectId, draft)
    await tx`update hyperframe_projects set draft = ${tx.json(JSON.parse(JSON.stringify(draft)))}, draft_version = draft_version + 1 where project_id = ${projectId}`
    await tx`update projects set title = ${draft.prompt.trim().split('\n')[0]!.slice(0, 80)}, updated_at = now() where id = ${projectId}`
    await finishRequest(tx, request.id, projectId, result)
    return result
  }) as Promise<SubmittedRevision>
}

export async function retryHyperframeGeneration(sql: Sql, userId: string, projectId: string, revisionId: string, requestKey: string, fundingId?: string): Promise<SubmittedRevision> {
  requireId(projectId)
  requireId(revisionId)
  return sql.begin(async tx => {
    const request = await reserveRequest(tx, userId, requestKey, 'retry-generation', { projectId, revisionId }, fundingId)
    if (request.result) {
      await lockProject(tx, userId, projectId)
      return request.result
    }
    const recovered = !fundingId && await recoverOwnedWorkerJob(tx, userId, projectId, 'revision_id', revisionId,
      ['hyperframes_generate', 'hyperframes_validate'])
    if (recovered) {
      const result = { revisionId, jobId: recovered.jobId }
      await finishRequest(tx, request.id, projectId, result)
      return result
    }
    const project = await lockProject(tx, userId, projectId)
    if (project.active_revision_id) throw new HyperframeError('PROJECT_BUSY', 'This project is already generating a revision.', 409)
    const [revision] = await tx`select * from hyperframe_revisions where id = ${revisionId} and project_id = ${projectId}`
    if (!revision) notFound()
    if (revision.source_status !== 'failed') throw new HyperframeError('RETRY_UNAVAILABLE', 'Only a failed generation can be retried. Use the prompt to create a new revision.')
    // A failed legacy source may still have a queued layer entry. Retire it
    // in this transaction before reserving the retry on the same origin.
    await tx`update hyperframe_layer_runs set status='failed' where revision_id=${revisionId}
      and status='queued' and request->>'mode'='scene'`
    await tx`select set_config('klipmatic.retry',${revisionId},true)`
    const result = await insertRevision(tx, userId, projectId, revision.input as HyperframeDraft, revisionId, revision.starter)
    await finishRequest(tx, request.id, projectId, result)
    return result
  }) as Promise<SubmittedRevision>
}

export async function createLegacyEditableCopy(sql: Sql, userId: string, projectId: string, revisionId: string, requestKey: string): Promise<SubmittedRevision> {
  requireId(revisionId)
  return sql.begin(async tx => {
    const receipt = await reserveRequest(tx, userId, requestKey, 'legacy-editable-copy', { projectId, revisionId })
    const project = await lockProject(tx, userId, projectId)
    if (receipt.result) return receipt.result as SubmittedRevision
    if (project.active_revision_id) throw new HyperframeError('PROJECT_BUSY', 'This project is already generating a revision.', 409)
    const [revision] = await tx`select r.* from hyperframe_revisions r where r.id=${revisionId} and r.project_id=${projectId}
      and not exists (select 1 from hyperframe_layer_scenes s where s.revision_id=r.id)`
    if (!revision) notFound()
    const draft = validateDraft({ ...revision.input, baseRevisionId: revision.source_status === 'ready' ? revisionId : null }, true)
    const result = await insertRevision(tx, userId, projectId, draft, revisionId, revision.starter)
    await finishRequest(tx, receipt.id, projectId, result)
    return result
  }) as Promise<SubmittedRevision>
}

export async function retryHyperframeRender(sql: Sql, userId: string, projectId: string, revisionId: string, requestKey: string): Promise<SubmittedRevision> {
  requireId(projectId)
  requireId(revisionId)
  return sql.begin(async tx => {
    const request = await reserveRequest(tx, userId, requestKey, 'retry-render', { projectId, revisionId })
    if (request.result) {
      await lockProject(tx, userId, projectId)
      return request.result
    }
    const recovered = await recoverOwnedWorkerJob(tx, userId, projectId, 'revision_id', revisionId, ['hyperframes_render'])
    if (recovered) {
      const result = { revisionId, jobId: recovered.jobId }
      await finishRequest(tx, request.id, projectId, result)
      return result
    }
    const project = await lockProject(tx, userId, projectId)
    const [revision] = await tx`select * from hyperframe_revisions where id = ${revisionId} and project_id = ${projectId}`
    if (!revision) notFound()
    if (revision.source_status !== 'ready') throw new HyperframeError('SOURCE_NOT_READY', 'This revision has no validated source to render.')
    if (project.active_revision_id) throw new HyperframeError('PROJECT_BUSY', 'This project is already processing a revision.', 409)
    if (!['failed', 'pending'].includes(String(revision.render_status))) throw new HyperframeError('RETRY_UNAVAILABLE', 'This video is already rendered or in progress.')
    const [job] = await tx`insert into jobs (type, payload, user_id, project_id, max_attempts) values ('hyperframes_render', ${tx.json({ revision_id: revisionId, stage_key: `manual-${requestKey}`, candidate_hash: revision.source_hash, bundle_key: revision.source_key, render_only: true })}, ${userId}, ${projectId}, 1) returning id`
    await tx`update hyperframe_revisions set render_status = 'pending', error_code = null, error_message = null, updated_at = now() where id = ${revisionId}`
    await tx`update hyperframe_projects set active_revision_id = ${revisionId}, updated_at = now() where project_id = ${projectId}`
    const result = { revisionId, jobId: String(job!.id) }
    await finishRequest(tx, request.id, projectId, result)
    return result
  }) as Promise<SubmittedRevision>
}
