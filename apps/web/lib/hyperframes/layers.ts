import { randomUUID } from 'node:crypto'
import type { Sql, TransactionSql } from 'postgres'
import { createComposition, FRAME_ID, LAYER_KINDS, makeLayer, MAX_LAYERS, mergeComposition, parseComposition, parseLayer, type Composition, type CompositionChanges, type Layer, type LayerKind, type PendingLayer } from '../../../../packages/hyperframes/src/layers'
import { findLayerStyle, insertLayerStyle } from '../../../../packages/hyperframes/src/layer-styles'
import { HyperframeError, notFound, requireId } from './errors'
import { layerAssets } from './layerAssets'
import { lockProject } from './projects'
import { finishRequest, reserveRequest } from './requests'
import type { HyperframeDraft } from './types'
import { requireVersion, validateDraft } from './validation'
import { ownedWorkerProgress, recoverOwnedWorkerJob, type WorkerAvailabilitySnapshot } from '../workerJobs'

export interface LayerSuggestion { id: string; targetId: string; before: Layer; layer: Layer; applied: boolean }
export interface LayerSceneDto {
  revisionId: string
  version: number
  sequence: number
  state: 'pending' | 'generating' | 'ready' | 'failed'
  error: string | null
  document: Composition
  pending: Array<PendingLayer & { runId: string }>
  suggestions: LayerSuggestion[]
  images: Record<string, string>
  workerProgress?: { timedOut: boolean; runId: string | null; availability: WorkerAvailabilitySnapshot }
}

type LayerRunMode = 'scene' | 'new' | 'change'
interface LayerRun {
  mode: LayerRunMode
  prompt: string
  slots: Layer[]
  expected?: Layer
  targetId?: string
  fixedPreset?: boolean
  styleEffect?: Extract<Layer, { kind: 'effect' }>
}

type Pending = PendingLayer & { runId: string; prepared?: Layer }

export function validComposition(input: unknown): Composition {
  try { return parseComposition(input) }
  catch (error) { throw new HyperframeError('INVALID_LAYERS', error instanceof Error ? error.message : 'Lapisan tidak valid.') }
}

export async function authorizeLayerImages(sql: Sql, userId: string, projectId: string, revisionId: string, scene: Composition) {
  const images = await layerAssets(sql, userId, projectId, revisionId)
  const owned = new Set(images.map(image => image.assetId))
  if (scene.layers.some(layer => layer.kind === 'image' && layer.assetId && !owned.has(layer.assetId))) {
    throw new HyperframeError('INPUT_NOT_READY', 'Simpan gambar lapisan sebelum melanjutkan.', 409)
  }
  return images
}

const json = (input: unknown) => JSON.parse(JSON.stringify(input))

export function getLayerScene(sql: Sql, userId: string, projectId: string, revisionId: string): Promise<LayerSceneDto>
export function getLayerScene(sql: Sql, userId: string, projectId: string, revisionId: string, after: number, watchWorkers?: boolean): Promise<LayerSceneDto | null>
export async function getLayerScene(sql: Sql, userId: string, projectId: string, revisionId: string, after?: number,
  watchWorkers = false): Promise<LayerSceneDto | null> {
  requireId(projectId)
  requireId(revisionId)
  const [row] = await sql`select s.* from hyperframe_layer_scenes s join projects p on p.id=s.project_id
    where s.project_id=${projectId} and s.revision_id=${revisionId} and p.user_id=${userId}`
  if (!row) notFound()
  const pending = row.pending as Pending[]
  const working = row.state === 'generating' || row.state === 'pending' || pending.some(item => item.status === 'pending')
  if (after === Number(row.sequence) && !(watchWorkers && working)) return null
  const progress = working
    ? await ownedWorkerProgress(sql, userId, projectId, 'revision_id', revisionId, ['hyperframes_layers']) : null
  const assets = await layerAssets(sql, userId, projectId, revisionId)
  const document = validComposition(row.document)
  const frames = document.output.duration * document.output.fps
  return {
    revisionId, version: Number(row.edit_version), sequence: Number(row.sequence), state: row.state,
    error: row.error_message ?? null, document,
    suggestions: (row.suggestions as LayerSuggestion[]).map(item => ({
      ...item, before: parseLayer(item.before, frames), layer: parseLayer(item.layer, frames),
    })),
    pending: pending.map(({ prepared: _prepared, ...item }) => item),
    ...(progress ? { workerProgress: progress } : {}),
    images: Object.fromEntries(assets.map(asset => [
      asset.assetId, '/api/hyperframes/projects/' + projectId + '/revisions/' + revisionId + '/layers/assets/' + asset.assetId,
    ])),
  }
}

async function enqueueLayerRun(
  tx: TransactionSql, userId: string, projectId: string, revisionId: string, run: LayerRun,
  planned: Array<{ layer: Layer; before: string[]; prepared?: boolean }> =
    run.slots.map((layer, index) => ({ layer, before: run.slots.slice(index + 1).map(slot => slot.id) })),
): Promise<string> {
  const runId = randomUUID()
  const [scene] = await tx`select pending,sequence,document from hyperframe_layer_scenes where revision_id=${revisionId} and project_id=${projectId} for update`
  if (!scene) notFound()
  const pending = (scene.pending as Pending[]).filter(item => !planned.some(slot => slot.layer.id === item.id))
  const occupied = new Set([...(scene.document as Composition).layers, ...pending, ...planned.map(slot => slot.layer)].map(item => item.id))
  if (occupied.size > MAX_LAYERS) {
    throw new HyperframeError('TOO_MANY_LAYERS', 'Komposisi ini sudah mencapai batas lapisan.')
  }
  pending.push(...planned.map(({ layer: slot, before, prepared }) => ({
    id: slot.id, name: slot.name, kind: slot.kind, start: slot.start, end: slot.end, groupId: slot.groupId,
    status: 'pending' as const, runId, before, draft: slot,
    ...(prepared ? { prepared: slot } : {}),
  })))
  const ordinal = Number(scene.sequence) + 1
  await tx`update hyperframe_layer_scenes set pending=${tx.json(json(pending))},sequence=${ordinal},error_message=null,
    state=case when ${run.mode}='scene' then 'pending' else state end,updated_at=now() where revision_id=${revisionId}`
  await tx`insert into hyperframe_layer_runs (id,project_id,revision_id,ordinal,target_id,request)
    values (${runId},${projectId},${revisionId},${ordinal},${run.targetId ?? null},${tx.json(json(run))})`
  const [job] = await tx`insert into jobs (type,payload,user_id,project_id,max_attempts)
    values ('hyperframes_layers',${tx.json({ revision_id: revisionId, run_id: runId })},${userId},${projectId},1) returning id`
  return String(job!.id)
}

export async function startLayerGeneration(tx: TransactionSql, userId: string, projectId: string, revisionId: string, draft: HyperframeDraft) {
  const style = draft.layerStyleId ? findLayerStyle(draft.layerStyleId) : undefined
  let scene = createComposition(draft.output)
  let slots: Layer[] = []
  let plan: Array<{ layer: Layer; before: string[]; prepared?: boolean }> = []
  let styleEffect: LayerRun['styleEffect']
  if (style) {
    scene = insertLayerStyle(scene, style.id, 'preset', 0, draft.layerPresentation ?? 'separate')
    if (!style.effect) {
      slots = scene.layers.filter(layer => layer.kind === 'text' || (layer.kind === 'image' && draft.assetIds.length > 0))
      const slotIds = new Set(slots.map(layer => layer.id))
      plan = scene.layers.flatMap((layer, index) => {
        const waits = layer.kind === 'effect' && !!layer.targetId && slotIds.has(layer.targetId)
        return slotIds.has(layer.id) || waits
          ? [{ layer, before: scene.layers.slice(index + 1).map(item => item.id), prepared: waits }]
          : []
      })
      scene.layers = scene.layers.filter(layer => !plan.some(item => item.layer.id === layer.id))
    } else if (style.effect !== 'grain') {
      const layer = scene.layers.pop()
      if (layer?.kind === 'effect') styleEffect = layer
    }
  }
  await tx`insert into hyperframe_layer_scenes (project_id,revision_id,document,state)
    values (${projectId},${revisionId},${tx.json(json(scene))},'pending')`
  return enqueueLayerRun(tx, userId, projectId, revisionId, {
    mode: 'scene', prompt: draft.prompt, slots, fixedPreset: !!style && !style.effect, styleEffect,
  }, plan)
}

export async function createBlankLayerScene(sql: Sql, userId: string, projectId: string, raw: unknown, requestKey: string) {
  const draft = validateDraft(raw)
  return sql.begin(async tx => {
    const receipt = await reserveRequest(tx, userId, requestKey, 'layers-blank', { projectId, draft })
    await lockProject(tx, userId, projectId)
    if (receipt.result) return receipt.result as { revisionId: string }
    const revisionId = randomUUID()
    const [number] = await tx`select coalesce(max(number),0)+1 as next from hyperframe_revisions where project_id=${projectId}`
    await tx`insert into hyperframe_revisions (id,project_id,number,input) values (${revisionId},${projectId},${number!.next},${tx.json(json(draft))})`
    await tx`insert into hyperframe_layer_scenes (project_id,revision_id,document) values (${projectId},${revisionId},${tx.json(json(createComposition(draft.output)))})`
    await tx`update hyperframe_projects set selected_revision_id=${revisionId},updated_at=now() where project_id=${projectId}`
    await finishRequest(tx, receipt.id, projectId, { revisionId })
    return { revisionId }
  })
}

export async function saveLayerEdit(sql: Sql, userId: string, projectId: string, revisionId: string, input: Record<string, unknown>) {
  requireId(revisionId)
  requireVersion(input.expectedVersion)
  if (!Array.isArray(input.changes) || input.changes.length > MAX_LAYERS * 2) throw new HyperframeError('INVALID_LAYERS', 'Perubahan lapisan tidak valid.')
  const expectedVersion = input.expectedVersion
  const changes = input.changes as CompositionChanges['changes']
  return sql.begin(async tx => {
    await lockProject(tx, userId, projectId)
    const [row] = await tx`select * from hyperframe_layer_scenes where revision_id=${revisionId} and project_id=${projectId} for update`
    if (!row) notFound()
    if (row.edit_version !== expectedVersion) throw new HyperframeError('LAYER_CONFLICT', 'Layers changed in another tab. Reload or save as a new version.', 409)
    const doc = row.document as Composition
    for (const change of changes) {
      if (!change || typeof change.id !== 'string' || !FRAME_ID.test(change.id) || (change.value && change.value.id !== change.id)) {
        throw new HyperframeError('INVALID_LAYERS', 'ID perubahan lapisan tidak valid.')
      }
      const { value, fields } = change
      if (fields !== undefined && (!value || !Array.isArray(fields) || fields.length === 0 ||
        fields.some(field => typeof field !== 'string' || field === 'id' || field === 'kind' || !Object.hasOwn(value, field)))) {
        throw new HyperframeError('INVALID_LAYERS', 'The layer edit contains invalid fields.')
      }
    }
    const groups = input.groups === undefined ? undefined : validComposition({ ...doc, layers: [], groups: input.groups }).groups
    const order = Array.isArray(input.order) ? input.order.filter((id): id is string => typeof id === 'string') : undefined
    const next = validComposition(mergeComposition(doc, { changes, order, groups }))
    await authorizeLayerImages(tx as unknown as Sql, userId, projectId, revisionId, next)
    const groupIds = new Set(next.groups.map(group => group.id))
    const previousIds = new Set(doc.layers.map(layer => layer.id))
    const nextIds = new Set(next.layers.map(layer => layer.id))
    const pending = (row.pending as Pending[]).filter(item => {
      const groupStillExists = !item.groupId || groupIds.has(item.groupId)
      const adoptedOrDeleted = previousIds.has(item.id) !== nextIds.has(item.id)
      return groupStillExists && !adoptedOrDeleted
    })
    if (new Set([...next.layers, ...pending].map(item => item.id)).size > MAX_LAYERS) {
      throw new HyperframeError('TOO_MANY_LAYERS', 'Komposisi ini sudah mencapai batas lapisan.')
    }
    const removed = (row.pending as Pending[]).filter(item => !pending.includes(item))
    const touched = [...new Set([...(row.touched_layers as string[]), ...changes.map(change => change.id), ...removed.map(item => item.id)])].slice(-MAX_LAYERS * 2)
    const editSequences = Object.fromEntries(next.layers.flatMap(layer => row.layer_edit_sequences[layer.id]
      ? [[layer.id, row.layer_edit_sequences[layer.id]]] : []))
    const authorSequence = Number(row.sequence) + 1
    for (const change of changes) editSequences[change.id] = authorSequence
    await tx`update hyperframe_layer_scenes set document=${tx.json(json(next))},touched_layers=${tx.json(touched)},pending=${tx.json(json(pending))},
      layer_edit_sequences=${tx.json(editSequences)},
      edit_version=edit_version+1,sequence=sequence+1,updated_at=now() where revision_id=${revisionId}`
    return getLayerScene(tx as unknown as Sql, userId, projectId, revisionId)
  })
}

export async function promptLayer(sql: Sql, userId: string, projectId: string, revisionId: string, input: Record<string, unknown>) {
  requireId(revisionId)
  requireId(input.requestKey)
  const requestKey = input.requestKey
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : ''
  if (!prompt || prompt.length > 4000) throw new HyperframeError('INVALID_PROMPT', 'Masukkan instruksi lapisan hingga 4.000 karakter.')
  return sql.begin(async tx => {
    const receipt = await reserveRequest(tx, userId, requestKey, 'layers-prompt', { projectId, revisionId, input })
    await lockProject(tx, userId, projectId)
    if (receipt.result) return receipt.result as { jobId: string; layerId: string }
    const [row] = await tx`select document from hyperframe_layer_scenes where revision_id=${revisionId} and project_id=${projectId} for update`
    if (!row) notFound()
    const doc = row.document as Composition
    const frames = doc.output.duration * doc.output.fps
    const start = typeof input.frame === 'number' && Number.isFinite(input.frame) ? Math.max(0, Math.min(frames - 1, Math.round(input.frame))) : 0
    const existing = typeof input.targetId === 'string' ? doc.layers.find(layer => layer.id === input.targetId) : null
    if (input.targetId && !existing) notFound()
    if (!existing && !LAYER_KINDS.includes(input.kind as LayerKind)) throw new HyperframeError('INVALID_LAYERS', 'Pilih jenis lapisan.')
    let slot = existing ?? makeLayer(input.kind as LayerKind, randomUUID(), start, frames)
    if (slot.kind === 'image' && typeof input.assetId === 'string') slot = { ...slot, assetId: input.assetId }
    if (slot.kind === 'image' && slot.assetId) {
      validComposition({ ...doc, layers: [...doc.layers.filter(item => item.id !== slot.id), slot] })
    }
    if (slot.kind === 'effect' && typeof input.effectTarget === 'string') {
      const validTarget = doc.layers.some(layer => layer.id === input.effectTarget && layer.kind !== 'effect') ||
        doc.groups.some(group => group.id === input.effectTarget)
      if (!validTarget) throw new HyperframeError('INVALID_LAYERS', 'Pilih target efek di timeline.')
      slot = { ...slot, targetId: input.effectTarget, effect: 'bounce' }
    }
    await authorizeLayerImages(tx as unknown as Sql, userId, projectId, revisionId, { ...doc, layers: [slot] })
    const jobId = await enqueueLayerRun(tx, userId, projectId, revisionId, {
      mode: existing ? 'change' : 'new', prompt, slots: [slot], expected: existing ?? undefined, targetId: existing?.id,
    })
    const result = { jobId, layerId: slot.id }
    await finishRequest(tx, receipt.id, projectId, result)
    return result
  })
}

export async function retryLayerRun(sql: Sql, userId: string, projectId: string, revisionId: string, runId: string | null, requestKey: string) {
  requireId(revisionId)
  requireId(projectId)
  if (runId !== null) requireId(runId)
  return sql.begin(async tx => {
    const receipt = await reserveRequest(tx, userId, requestKey, 'layers-retry', { projectId, revisionId, runId })
    if (receipt.result) {
      await lockProject(tx, userId, projectId)
      return receipt.result
    }
    const [activeRun] = await tx`select id from hyperframe_layer_runs
      where project_id=${projectId} and revision_id=${revisionId} and status in ('queued','running')
        and (id=${runId}::uuid or (${runId}::uuid is null and request->>'mode'='scene'))
      order by ordinal desc limit 1`
    if (activeRun) {
      const recovered = await recoverOwnedWorkerJob(tx, userId, projectId, 'run_id', String(activeRun.id), ['hyperframes_layers'])
      if (recovered) {
        const result = { jobId: recovered.jobId }
        await finishRequest(tx, receipt.id, projectId, result)
        return result
      }
    }
    await lockProject(tx, userId, projectId)
    const [row] = await tx`select p.id,p.request,p.status,s.pending from hyperframe_layer_runs p join hyperframe_layer_scenes s on s.revision_id=p.revision_id
      where (p.id=${runId}::uuid or (${runId}::uuid is null and p.request->>'mode'='scene'))
      and p.revision_id=${revisionId} and p.project_id=${projectId}
      and p.status='failed' order by p.ordinal desc limit 1 for update of p,s`
    if (!row || row.status !== 'failed') throw new HyperframeError('RETRY_UNAVAILABLE', 'Pilih generasi lapisan yang gagal.', 409)
    const old = row.request as LayerRun
    const slots = (row.pending as Pending[]).filter(item => item.runId === row.id && item.status === 'failed')
    const retrySlots = slots.map(item => old.slots.find(layer => layer.id === item.id) ?? {
      ...makeLayer(item.kind, item.id, item.start, item.end), name: item.name, groupId: item.groupId ?? null,
    })
    const retry = {
      ...old, slots: retrySlots.length ? retrySlots : old.slots,
      ...(retrySlots.length ? { styleEffect: undefined } : {}),
    }
    const plan = retry.slots.map((layer, index) => ({ layer, before: slots[index]?.before ?? [] }))
    const jobId = await enqueueLayerRun(tx, userId, projectId, revisionId, retry, plan)
    if (retry.mode === 'scene') {
      await tx`update hyperframe_projects set active_revision_id=${revisionId},updated_at=now()
        where project_id=${projectId} and active_revision_id is null`
    }
    const result = { jobId }
    await finishRequest(tx, receipt.id, projectId, result)
    return result
  })
}

export async function forkLayerScene(sql: Sql, userId: string, projectId: string, revisionId: string, payload: Record<string, unknown>) {
  requireId(revisionId)
  requireId(payload.requestKey)
  const requestKey = payload.requestKey
  const doc = validComposition(payload.document)
  await authorizeLayerImages(sql, userId, projectId, revisionId, doc)
  return sql.begin(async tx => {
    const receipt = await reserveRequest(tx, userId, requestKey, 'layers-fork', { projectId, revisionId, doc })
    await lockProject(tx, userId, projectId)
    if (receipt.result) return receipt.result as { revisionId: string }
    const [source] = await tx`select r.input,r.starter from hyperframe_revisions r join hyperframe_layer_scenes s on s.revision_id=r.id
      where r.project_id=${projectId} and r.id=${revisionId}`
    if (!source) notFound()
    const [number] = await tx`select coalesce(max(number),0)+1 as next from hyperframe_revisions where project_id=${projectId}`
    const next = randomUUID()
    await tx`insert into hyperframe_revisions (id,project_id,number,parent_revision_id,input,starter) values (${next},${projectId},${number!.next},${revisionId},${tx.json(source.input)},${source.starter ? tx.json(source.starter) : null})`
    await tx`insert into hyperframe_layer_scenes (project_id,revision_id,document) values (${projectId},${next},${tx.json(json(doc))})`
    await tx`insert into hyperframe_revision_inputs (project_id,revision_id,asset_id,path,mime_type,snapshot_key,sha256,bytes,hold_until)
      select project_id,${next},asset_id,path,mime_type,snapshot_key,sha256,bytes,null from hyperframe_revision_inputs where revision_id=${revisionId} and snapshot_key is not null`
    await tx`update hyperframe_projects set selected_revision_id=${next} where project_id=${projectId}`
    await finishRequest(tx, receipt.id, projectId, { revisionId: next })
    return { revisionId: next }
  })
}
