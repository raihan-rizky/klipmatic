import { randomUUID } from 'node:crypto'
import type { Sql, TransactionSql } from 'postgres'
import { normalizeEditSpec } from '@klipmatic/engine'
import { ADDABLE_LAYER_KINDS, changedLayerFields, createComposition, FRAME_ID, makeLayer, MAX_COMPOSITION_LAYERS, MAX_LAYERS, mergeComposition, parseComposition, parseLayer, parseLayerGroup, parseSceneTransition, type Composition, type CompositionChanges, type Layer, type PendingLayer, type VisualLayer, type VisualLayerKind } from '../../../../packages/hyperframes/src/layers'
import { sceneTransitionKey, type SceneTransitionChange } from '../../../../packages/hyperframes/src/scene-transitions'
import { findLayerStyle, insertLayerStyle } from '../../../../packages/hyperframes/src/layer-styles'
import { compileModuleCatalog, type LayerModuleOptions } from '../../../../packages/hyperframes/src/layer-modules'
import { LUNA_PROFILE_VERSION } from '../../../../packages/hyperframes/src/luna-profiles'
import exampleFilms from '../../../../packages/hyperframes/assets/style-examples.json'
import { HyperframeError, notFound, requireId } from './errors'
import { hasGenerationWork, layerGenerationReport, type GenerationRunRow, type LayerGenerationReport, type LayerGenerationMode } from './generationProgress'
import { layerAssets } from './layerAssets'
import { lockProject } from './projects'
import { finishRequest, reserveRequest } from './requests'
import type { HyperframeDraft } from './types'
import { DEFAULT_DRAFT, referenceStyleId } from './types'
import { requireVersion, validateDraft } from './validation'
import { ownedWorkerProgress, recoverOwnedWorkerJob, type WorkerAvailabilitySnapshot } from '../workerJobs'
import { CLIP_PROMPT_LAYER_KINDS, type ClipLayerPromptReceipt } from '../clipTimelineLayers'

export interface LayerSuggestion { id: string; targetId: string; before: Layer; layer: Layer; applied: boolean }
export interface LayerGroupChange { before: Layer; layer: Layer; fields: string[] }
export interface LayerGroupSuggestion { id: string; targetId: string; changes: LayerGroupChange[]; applied: boolean }
export interface PromptReviewChoice { id: string; fields: string[]; current: Record<string, unknown> }
type SavedSuggestion = LayerSuggestion | LayerGroupSuggestion
export interface LayerSceneDto {
  revisionId: string
  version: number
  sequence: number
  state: 'pending' | 'generating' | 'ready' | 'failed'
  error: string | null
  document: Composition
  pending: Array<PendingLayer & { runId: string }>
  suggestions: LayerSuggestion[]
  groupSuggestions?: LayerGroupSuggestion[]
  images: Record<string, string>
  workerProgress?: { timedOut: boolean; runId: string | null; availability: WorkerAvailabilitySnapshot }
  generation?: LayerGenerationReport
}

interface LayerRun {
  mode: LayerGenerationMode
  prompt: string
  slots: VisualLayer[]
  expected?: Layer
  targetId?: string
  groupId?: string
  fixedPreset?: boolean
  refinePrompts?: boolean
  generationQuality?: HyperframeDraft['generationQuality']
  carriedGroupIds?: string[]
  soundEffects?: boolean
  soundGroup?: Pick<Composition['groups'][number], 'id' | 'start' | 'end'>
  moduleCatalog?: ReturnType<typeof compileModuleCatalog>
  modulePlan?: unknown
  styleEffect?: Extract<Layer, { kind: 'effect' }>
  guided?: true
  actionDirection?: true
  motionStyleId?: HyperframeDraft['motionStyleId']
  briefPlanner?: 1
  referenceArt?: 1
  referenceDigest?: string
  profile?: { id: string; version: number }
  shotRepair?: { attempt: number }
  storyboardPlan?: { scenes: Array<{ id: string; group: Pick<Composition['groups'][number], 'id'> }> }
  resumeSceneIds?: string[]
}

type Pending = PendingLayer & { runId: string; prepared?: Layer }

export function validComposition(input: unknown): Composition {
  try { return parseComposition(input) }
  catch (error) { throw new HyperframeError('INVALID_LAYERS', error instanceof Error ? error.message : 'Lapisan tidak valid.') }
}

function validateTransitionChanges(input: unknown): SceneTransitionChange[] | undefined {
  if (input === undefined) return undefined
  const invalid = () => new HyperframeError('INVALID_LAYERS', 'The transition edit is invalid.')
  if (!Array.isArray(input) || input.length > MAX_LAYERS * 2) throw invalid()
  const used = new Set<string>()
  return input.map(change => {
    if (!change || typeof change.fromGroupId !== 'string' || typeof change.toGroupId !== 'string' ||
      !FRAME_ID.test(change.fromGroupId) || !FRAME_ID.test(change.toGroupId) || change.fromGroupId === change.toGroupId) throw invalid()
    const fromGroupId = change.fromGroupId, toGroupId = change.toGroupId
    const key = sceneTransitionKey({ fromGroupId, toGroupId })
    if (used.has(key)) throw invalid()
    used.add(key)
    try {
      const value = change.value === null ? null : parseSceneTransition(change.value)
      if (value && sceneTransitionKey(value) !== key) throw invalid()
      return { fromGroupId, toGroupId, value }
    } catch { throw invalid() }
  })
}

function validateGroupChanges(input: unknown, frames: number): CompositionChanges['groupChanges'] {
  if (input === undefined) return undefined
  const invalid = () => new HyperframeError('INVALID_LAYERS', 'The group edit is invalid.')
  if (!Array.isArray(input) || input.length > MAX_LAYERS * 2) throw invalid()
  const used = new Set<string>()
  return input.map(change => {
    if (!change || typeof change.id !== 'string' || !FRAME_ID.test(change.id) || used.has(change.id)) throw invalid()
    used.add(change.id)
    try {
      const value = change.value === null ? null : parseLayerGroup(change.value, frames)
      if (value && value.id !== change.id) throw invalid()
      return { id: change.id, value }
    } catch { throw invalid() }
  })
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
export function getLayerScene(sql: Sql, userId: string, projectId: string, revisionId: string, after: number, watchWorkers?: boolean, afterProgress?: string): Promise<LayerSceneDto | null>
export async function getLayerScene(sql: Sql, userId: string, projectId: string, revisionId: string, after?: number,
  watchWorkers = false, afterProgress?: string): Promise<LayerSceneDto | null> {
  requireId(projectId)
  requireId(revisionId)
  const [row] = await sql`select s.*,statement_timestamp() as observed_at, generation.runs
    from hyperframe_layer_scenes s join projects p on p.id=s.project_id
    left join lateral (
      select coalesce(jsonb_agg(jsonb_build_object(
        'run_id',r.id,'target_id',r.target_id,'mode',r.mode,'personal',r.personal,'style_reference',r.style_reference,'status',r.status,'created_at',r.created_at,
        'failure',case when r.status='failed' then jsonb_build_object('code',j.error_code,'message',r.error_message) end,
        'shot_repair',case when r.shot_repair is not null then jsonb_build_object(
          'attempt',r.shot_repair->'attempt','limit',r.shot_repair->'limit','outline',r.shot_repair->'outline',
          'approved',array(select jsonb_object_keys(r.shot_repair->'approved')),
          'visible',array(select item->>'id' from jsonb_array_elements(s.document->'groups') item)
        ) end,
        'job_at',j.updated_at,'job_attempt',j.attempts,'job_running',j.status='running','attempt_data',to_jsonb(a),
        'timed_out_at',case when j.status='running' and j.worker_deadline_at <= statement_timestamp() then j.worker_deadline_at end
      ) order by r.target_id),'[]') as runs
      from (
        select distinct on (scope.target_id) r.id,scope.target_id,scope.mode,r.request->'personalVideo' as personal,
          (r.request->>'referenceArt'='1' and not (r.request ? 'storyboardPlan')) as style_reference,
          r.request->'shotRepair' as shot_repair,r.status,r.created_at,r.error_message
        from hyperframe_layer_runs r
        cross join lateral (select r.request->>'mode' as mode,
          case when r.request->>'mode'='scene' then '' else coalesce(r.target_id,r.request->'slots'->0->>'id') end as target_id) scope
        where r.revision_id=s.revision_id and r.project_id=s.project_id
          and (scope.mode='scene' or (scope.mode in ('new','change') and exists (
            select 1 from jsonb_array_elements((s.document->'layers') || (s.document->'groups') || s.pending) item where item->>'id'=scope.target_id
          )))
        order by scope.target_id,r.ordinal desc
      ) r
      left join lateral (select * from hyperframe_layer_run_attempts where run_id=r.id order by attempt desc limit 1) a on true
      left join jobs j on j.type='hyperframes_layers' and j.project_id=p.id and j.user_id=p.user_id
        and j.payload->>'run_id'=r.id::text and j.payload->>'revision_id'=s.revision_id::text
    ) generation on true
    where s.project_id=${projectId} and s.revision_id=${revisionId} and p.user_id=${userId}`
  if (!row) notFound()
  const pending = row.pending as Pending[]
  const runs = row.runs as GenerationRunRow[]
  const working = row.state === 'generating' || row.state === 'pending' || pending.some(item => item.status === 'pending') ||
    runs.some(run => run.status === 'queued' || run.status === 'running')
  const generation = layerGenerationReport(row.runs as GenerationRunRow[], row.observed_at as Date, new Set(pending.map(item => item.runId)))
  const progressChanged = afterProgress !== undefined && afterProgress !== (generation?.cursor ?? '')
  if (after === Number(row.sequence) && !(watchWorkers && (working || progressChanged))) return null
  const progress = working
    ? await ownedWorkerProgress(sql, userId, projectId, 'revision_id', revisionId, ['hyperframes_layers']) : null
  const assets = await layerAssets(sql, userId, projectId, revisionId)
  const document = validComposition(row.document)
  const frames = document.output.duration * document.output.fps
  const suggestions = (row.suggestions as SavedSuggestion[]).filter(item => {
    const current = generation?.byLayer[item.targetId]
    return !current || current.runId === item.id
  })
  const singles = suggestions.filter((item): item is LayerSuggestion => !('changes' in item))
  const check = singles.filter(item => !item.applied && item.layer.groupId).map(item => item.id)
  const superseded = check.length ? await sql`select distinct older.id from hyperframe_layer_runs older
    join hyperframe_layer_runs newer on newer.revision_id=older.revision_id and newer.ordinal>older.ordinal
    where older.id=any(${check}::uuid[]) and older.revision_id=${revisionId} and newer.request->>'groupId' is not null
      and exists (select 1 from jsonb_array_elements(newer.request->'slots') slot where slot->>'id'=older.target_id)` : []
  const stale = new Set(superseded.map(item => String(item.id)))
  return {
    revisionId, version: Number(row.edit_version), sequence: Number(row.sequence), state: row.state,
    error: row.error_message ?? null, document,
    suggestions: singles.filter(item => !stale.has(item.id)).map(item => ({
      ...item, before: parseLayer(item.before, frames), layer: parseLayer(item.layer, frames),
    })),
    groupSuggestions: suggestions.filter((item): item is LayerGroupSuggestion => 'changes' in item &&
      document.groups.some(group => group.id === item.targetId)),
    pending: pending.map(({ prepared: _prepared, ...item }) => item),
    ...(progress ? { workerProgress: progress } : {}),
    ...(generation ? { generation } : {}),
    images: Object.fromEntries(assets.map(asset => [
      asset.assetId, '/api/hyperframes/projects/' + projectId + '/revisions/' + revisionId + '/layers/assets/' + asset.assetId,
    ])),
  }
}

async function enqueueLayerRun(
  tx: TransactionSql, userId: string, projectId: string, revisionId: string, run: LayerRun,
  planned: Array<{ layer: VisualLayer; before: string[]; prepared?: boolean }> =
    run.slots.map((layer, index) => ({ layer, before: run.slots.slice(index + 1).map(slot => slot.id) })),
): Promise<string> {
  const runId = randomUUID()
  const [scene] = await tx`select pending,sequence,document from hyperframe_layer_scenes where revision_id=${revisionId} and project_id=${projectId} for update`
  if (!scene) notFound()
  const pending = (scene.pending as Pending[]).filter(item => !planned.some(slot => slot.layer.id === item.id))
  const occupied = new Set([...(scene.document as Composition).layers.filter(item => item.kind !== 'sound'), ...pending, ...planned.map(slot => slot.layer)].map(item => item.id))
  if (occupied.size > MAX_LAYERS) {
    throw new HyperframeError('TOO_MANY_LAYERS', 'Komposisi ini sudah mencapai batas lapisan.')
  }
  if (run.mode === 'change' && run.targetId) {
    const older = await tx`select a.run_id,a.attempt from hyperframe_layer_runs r
      join hyperframe_layer_run_attempts a on a.run_id=r.id
      where r.project_id=${projectId} and r.revision_id=${revisionId} and r.target_id=${run.targetId}
        and a.finished_at is null`
    for (const attempt of older) {
      await tx`select record_layer_generation_slots(${attempt.run_id},${attempt.attempt},null,${tx.json([
        { id: run.targetId, state: 'skipped', reason: 'superseded' },
      ])})`
      await tx`update hyperframe_layer_run_attempts set outcome='superseded',finished_at=clock_timestamp(),updated_at=clock_timestamp()
        where run_id=${attempt.run_id} and attempt=${attempt.attempt} and finished_at is null`
    }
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
    values ('hyperframes_layers',${tx.json({ revision_id: revisionId, run_id: runId,
      ...(run.generationQuality ? { generation_quality: run.generationQuality } : {}),
    })},${userId},${projectId},1) returning id`
  return String(job!.id)
}

function modulePalette(draft: HyperframeDraft): LayerModuleOptions | undefined {
  const style = draft.layerStyleId && findLayerStyle(draft.layerStyleId)
  if (!style || style.effect) return undefined
  const sample = insertLayerStyle(createComposition(draft.output), style.id, 'theme', 0, 'separate')
  const text = sample.layers.find(layer => layer.kind === 'text')
  const surface = sample.layers.find(layer => layer.kind === 'background' || layer.kind === 'shape')
  const accent = sample.layers.find(layer => layer.kind === 'shape' && layer !== surface)
  return text && surface ? { palette: { ink: text.color, font: text.font, surface: surface.color,
    accent: accent?.kind === 'shape' ? accent.color : text.color } } : undefined
}

export async function startLayerGeneration(tx: TransactionSql, userId: string, projectId: string, revisionId: string, draft: HyperframeDraft, carried?: Composition) {
  const style = draft.layerStyleId ? findLayerStyle(draft.layerStyleId) : undefined
  const modular = draft.generationMode === 'modules'
  const profileId = draft.styleProfileId ?? draft.motionStyleId ?? 'auto'
  const selectedFilm = referenceStyleId(draft)
  const reference = selectedFilm && exampleFilms[selectedFilm as keyof typeof exampleFilms]
  if (selectedFilm && !reference) throw new HyperframeError('INVALID_STYLE', 'Select an available example film.')
  let scene = carried ?? createComposition(draft.output)
  let slots: VisualLayer[] = []
  let plan: Array<{ layer: VisualLayer; before: string[]; prepared?: boolean }> = []
  let styleEffect: LayerRun['styleEffect']
  if (style && !modular) {
    scene = insertLayerStyle(scene, style.id, 'preset', 0, draft.layerPresentation ?? 'separate')
    if (!style.effect) {
      slots = scene.layers.filter((layer): layer is VisualLayer => layer.kind === 'text' || (layer.kind === 'image' && draft.assetIds.length > 0))
      const slotIds = new Set(slots.map(layer => layer.id))
      plan = scene.layers.flatMap((layer, index) => {
        if (layer.kind === 'sound') return []
        const waits = layer.kind === 'effect' && !!layer.targetId && slotIds.has(layer.targetId)
        return slotIds.has(layer.id) || waits
          ? [{ layer, before: scene.layers.slice(index + 1).map(item => item.id), prepared: waits }]
          : []
      })
      scene.layers = scene.layers.filter(layer => !plan.some(item => item.layer.id === layer.id))
    } else {
      const layer = scene.layers.pop()
      if (layer?.kind === 'effect') styleEffect = layer
    }
  }
  await tx`insert into hyperframe_layer_scenes (project_id,revision_id,document,state)
    values (${projectId},${revisionId},${tx.json(json(scene))},'pending')`
  const soundGroup = !modular && style && !style.effect ? scene.groups.find(group => group.id === 'preset-style') : undefined
  return enqueueLayerRun(tx, userId, projectId, revisionId, {
    mode: 'scene', prompt: draft.prompt, slots, fixedPreset: !modular && !!style && !style.effect, styleEffect,
    refinePrompts: draft.refinePrompts !== false,
    ...(draft.generationQuality ? { generationQuality: draft.generationQuality } : {}),
    ...(carried?.groups.length ? { carriedGroupIds: carried.groups.map(group => group.id) } : {}),
    soundEffects: draft.soundEffects !== false,
    ...(soundGroup ? { soundGroup: { id: soundGroup.id, start: soundGroup.start, end: soundGroup.end } } : {}),
    ...(modular ? { moduleCatalog: compileModuleCatalog(scene.output, draft.layerPresentation ?? 'grouped', modulePalette(draft)) } : {}),
    ...(!modular && !slots.length ? { guided: true, actionDirection: true } : {}),
    ...(!modular && !style ? {
      briefPlanner: 1 as const,
      profile: { id: profileId, version: LUNA_PROFILE_VERSION },
      ...(reference && { referenceArt: 1 as const, referenceDigest: reference.sourceDigest }),
    } : {}),
    ...(draft.motionStyleId ? { motionStyleId: draft.motionStyleId } : {}),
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
  if (!Array.isArray(input.changes) || input.changes.length > MAX_COMPOSITION_LAYERS * 2) throw new HyperframeError('INVALID_LAYERS', 'Perubahan lapisan tidak valid.')
  const expectedVersion = input.expectedVersion
  const changes = input.changes as CompositionChanges['changes']
  const transitionChanges = validateTransitionChanges(input.transitionChanges)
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
    const groups = input.groups === undefined ? undefined : validComposition({ ...doc, layers: [], groups: input.groups, sceneTransitions: undefined }).groups
    const groupChanges = validateGroupChanges(input.groupChanges, doc.output.duration * doc.output.fps)
    const order = Array.isArray(input.order) ? input.order.filter((id): id is string => typeof id === 'string') : undefined
    const next = validComposition(mergeComposition(doc, { changes, order, groups, groupChanges, transitionChanges }))
    await authorizeLayerImages(tx as unknown as Sql, userId, projectId, revisionId, next)
    const groupIds = new Set(next.groups.map(group => group.id))
    const previousIds = new Set(doc.layers.map(layer => layer.id))
    const nextIds = new Set(next.layers.map(layer => layer.id))
    const pending = (row.pending as Pending[]).filter(item => {
      const groupStillExists = !item.groupId || groupIds.has(item.groupId)
      const adoptedOrDeleted = previousIds.has(item.id) !== nextIds.has(item.id)
      return groupStillExists && !adoptedOrDeleted
    })
    if (new Set([...next.layers.filter(item => item.kind !== 'sound'), ...pending].map(item => item.id)).size > MAX_LAYERS) {
      throw new HyperframeError('TOO_MANY_LAYERS', 'Komposisi ini sudah mencapai batas lapisan.')
    }
    const removed = (row.pending as Pending[]).filter(item => !pending.includes(item))
    for (const runId of new Set(removed.map(item => item.runId))) {
      const slots = removed.filter(item => item.runId === runId).map(item => ({
        id: item.id,
        state: 'skipped',
        reason: item.groupId && !groupIds.has(item.groupId) ? 'group_removed'
          : nextIds.has(item.id) ? 'manual_takeover' : 'layer_removed',
      }))
      await tx`select record_layer_generation_slots(${runId},
        (select max(attempt) from hyperframe_layer_run_attempts where run_id=${runId}),null,${tx.json(slots)})`
    }
    const touched = [...new Set([...(row.touched_layers as string[]), ...changes.map(change => change.id), ...removed.map(item => item.id)])].slice(-MAX_COMPOSITION_LAYERS * 2)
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
  if (input.refinePrompts !== undefined && typeof input.refinePrompts !== 'boolean') throw new HyperframeError('INVALID_REQUEST', 'Choose whether to refine prompts.')
  return sql.begin(async tx => {
    const receipt = await reserveRequest(tx, userId, requestKey, 'layers-prompt', { projectId, revisionId, input }, input.fundingId)
    const project = await lockProject(tx, userId, projectId)
    if (receipt.result) return receipt.result as { jobId: string; layerId: string }
    const refinePrompts = (input.refinePrompts ?? project.draft?.refinePrompts) !== false
    const [row] = await tx`select document from hyperframe_layer_scenes where revision_id=${revisionId} and project_id=${projectId} for update`
    if (!row) notFound()
    const doc = row.document as Composition
    if (input.groupId !== undefined) {
      const group = doc.groups.find(item => item.id === input.groupId)
      if (!group || input.targetId !== undefined) notFound()
      const slots = doc.layers.filter((layer): layer is VisualLayer => layer.groupId === group.id && layer.kind !== 'sound')
      if (!slots.length) throw new HyperframeError('EMPTY_STARTER', 'Add a ready layer to this starter before prompting.')
      await authorizeLayerImages(tx as unknown as Sql, userId, projectId, revisionId, { ...doc, layers: slots })
      const jobId = await enqueueLayerRun(tx, userId, projectId, revisionId, {
        mode: 'change', prompt, refinePrompts, groupId: group.id, targetId: group.id, slots,
      }, [])
      const result = { jobId, layerId: group.id }
      await finishRequest(tx, receipt.id, projectId, result)
      return result
    }
    const frames = doc.output.duration * doc.output.fps
    const start = typeof input.frame === 'number' && Number.isFinite(input.frame) ? Math.max(0, Math.min(frames - 1, Math.round(input.frame))) : 0
    const existing = typeof input.targetId === 'string' ? doc.layers.find(layer => layer.id === input.targetId) : null
    if (input.targetId && !existing) notFound()
    if (existing?.kind === 'sound') throw new HyperframeError('INVALID_LAYERS', 'Edit sound effects in Properties.')
    if (!existing && !ADDABLE_LAYER_KINDS.includes(input.kind as typeof ADDABLE_LAYER_KINDS[number])) throw new HyperframeError('INVALID_LAYERS', 'Pilih jenis lapisan.')
    let slot = existing ?? makeLayer(input.kind as VisualLayerKind, randomUUID(), start, frames)
    if (slot.kind === 'image' && typeof input.assetId === 'string') slot = { ...slot, assetId: input.assetId }
    if (slot.kind === 'image' && slot.assetId) {
      validComposition({ ...doc, layers: [...doc.layers.filter(item => item.id !== slot.id), slot] })
    }
    if (slot.kind === 'effect' && typeof input.effectTarget === 'string') {
      const validTarget = doc.layers.some(layer => layer.id === input.effectTarget && layer.kind !== 'effect' && layer.kind !== 'sound') ||
        doc.groups.some(group => group.id === input.effectTarget)
      if (!validTarget) throw new HyperframeError('INVALID_LAYERS', 'Pilih target efek di timeline.')
      slot = { ...slot, targetId: input.effectTarget, effect: 'bounce' }
    }
    await authorizeLayerImages(tx as unknown as Sql, userId, projectId, revisionId, { ...doc, layers: [slot] })
    const jobId = await enqueueLayerRun(tx, userId, projectId, revisionId, {
      mode: existing ? 'change' : 'new', prompt, refinePrompts, slots: [slot], expected: existing ?? undefined, targetId: existing?.id,
    })
    const result = { jobId, layerId: slot.id }
    await finishRequest(tx, receipt.id, projectId, result)
    return result
  })
}

export async function startClipLayerPrompt(
  sql: Sql, owner: string, clipId: string, input: Record<string, unknown>, duration: HyperframeDraft['output']['duration'],
): Promise<ClipLayerPromptReceipt> {
  requireId(clipId)
  const requestKey = input.requestKey
  requireId(requestKey)
  const kind = CLIP_PROMPT_LAYER_KINDS.find(kind => kind === input.kind)
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : ''
  if (!kind || !prompt || prompt.length > 4000) {
    throw new HyperframeError('INVALID_PROMPT', 'Pilih jenis layer dan masukkan prompt hingga 4.000 karakter.')
  }
  return sql.begin(async tx => {
    const [clip] = await tx`select c.project_id,c.edit_spec,coalesce(c.origin_revision_id,e.revision_id) as revision_id
      from clips c join projects p on p.id=c.project_id
      left join hyperframe_exports e on e.id=c.origin_export_id and e.project_id=p.id
      where c.id=${clipId} and p.user_id=${owner} for no key update of c`
    if (!clip) notFound()
    await tx`insert into profiles (user_id) values (${owner}) on conflict (user_id) do nothing`
    const receipt = await reserveRequest(tx, owner, requestKey, 'clip-layer-prompt', { clipId, kind, prompt })
    if (receipt.result) {
      const { projectId, revisionId, layerId } = receipt.result as ClipLayerPromptReceipt
      return { projectId, revisionId, layerId }
    }

    const { width, height, frameRate: fps } = normalizeEditSpec(clip.edit_spec).output
    const draft = { ...DEFAULT_DRAFT, output: { width, height, fps, duration } }
    let rootId = clip.revision_id ? String(clip.revision_id) : null
    let projectId = rootId ? String(clip.project_id) : null
    if (!projectId) {
      const [prior] = await tx`select project_id,result->>'rootId' as root_id from hyperframe_requests
        where user_id=${owner} and action='clip-layer-prompt' and result->>'clipId'=${clipId}
          and project_id is not null order by created_at limit 1`
      if (prior) {
        projectId = String(prior.project_id)
        rootId = String(prior.root_id)
      } else {
        const [project] = await tx`insert into projects (user_id,kind,title) values (${owner},'hyperframes','Layer dari klip') returning id`
        projectId = String(project!.id)
        await tx`insert into hyperframe_projects (project_id,draft)
          values (${projectId},${tx.json(json({ ...draft, clipLayerWorkspace: true }))})`
      }
    }
    await lockProject(tx, owner, projectId)
    const revisionId = randomUUID()
    const [version] = await tx`select coalesce(max(number),0)+1 as next from hyperframe_revisions where project_id=${projectId}`
    await tx`insert into hyperframe_revisions (id,project_id,number,parent_revision_id,input)
      values (${revisionId},${projectId},${version!.next},${rootId},${tx.json(json({ ...draft, clipLayerFor: clipId }))})`
    const document = createComposition(draft.output)
    await tx`insert into hyperframe_layer_scenes (project_id,revision_id,document)
      values (${projectId},${revisionId},${tx.json(json(document))})`
    const layer = makeLayer(kind, randomUUID(), 0, Math.min(fps * 5, fps * duration))
    await enqueueLayerRun(tx, owner, projectId, revisionId, { mode: 'new', prompt, slots: [layer] })
    const result = { projectId, revisionId, layerId: layer.id }
    await finishRequest(tx, receipt.id, projectId, { ...result, clipId, rootId: rootId ?? revisionId })
    return result
  })
}

export async function retryLayerRun(sql: Sql, userId: string, projectId: string, revisionId: string, runId: string | null, requestKey: string, fundingId?: string) {
  requireId(revisionId)
  requireId(projectId)
  if (runId !== null) requireId(runId)
  return sql.begin(async tx => {
    const receipt = await reserveRequest(tx, userId, requestKey, 'layers-retry', { projectId, revisionId, runId }, fundingId)
    if (receipt.result) {
      await lockProject(tx, userId, projectId)
      return receipt.result
    }
    const latest = tx`not exists (select 1 from hyperframe_layer_runs newer
      where newer.revision_id=p.revision_id and newer.ordinal>p.ordinal
        and case when p.request->>'mode'='scene' then newer.request->>'mode'='scene'
          else newer.request->>'mode'<>'scene' and coalesce(newer.target_id,newer.request->'slots'->0->>'id')
            =coalesce(p.target_id,p.request->'slots'->0->>'id') end)`
    const [activeRun] = await tx`select p.id,p.request->'personalVideo' as personal from hyperframe_layer_runs p
      where p.project_id=${projectId} and p.revision_id=${revisionId} and p.status in ('queued','running')
        and (p.id=${runId}::uuid or (${runId}::uuid is null and p.request->>'mode'='scene'))
        and ${latest}
      order by p.ordinal desc limit 1`
    if (activeRun && !activeRun.personal && !fundingId) {
      const recovered = await recoverOwnedWorkerJob(tx, userId, projectId, 'run_id', String(activeRun.id), ['hyperframes_layers'])
      if (recovered) {
        const result = { jobId: recovered.jobId }
        await finishRequest(tx, receipt.id, projectId, result)
        return result
      }
    }
    await lockProject(tx, userId, projectId)
    const [row] = await tx`select p.id,p.request,s.pending,coalesce(a.has_plan,false) as has_plan
      from hyperframe_layer_runs p join hyperframe_layer_scenes s on s.revision_id=p.revision_id
      left join lateral (select slots is not null as has_plan from hyperframe_layer_run_attempts
        where run_id=p.id order by attempt desc limit 1) a on true
      where (p.id=${runId}::uuid or (${runId}::uuid is null and p.request->>'mode'='scene'))
      and p.revision_id=${revisionId} and p.project_id=${projectId}
      and ${latest}
      and p.status='failed' order by p.ordinal desc limit 1 for update of p,s`
    if (!row) throw new HyperframeError('RETRY_UNAVAILABLE', 'Pilih generasi lapisan yang gagal.', 409)
    const old = row.request as LayerRun
    const slots = (row.pending as Pending[]).filter(item => item.runId === row.id)
    if (!hasGenerationWork(row.has_plan, slots.length > 0)) {
      throw new HyperframeError('RETRY_UNAVAILABLE', 'There are no unfinished layers to retry.', 409)
    }
    const awaitingTargets = new Set(slots.filter(item => item.kind !== 'effect').map(item => item.id))
    const plan = slots.map(item => {
      const effect = item.prepared
      const prepared = effect?.kind === 'effect' && effect.targetId && awaitingTargets.has(effect.targetId) ? effect : null
      const layer = prepared ?? old.slots.find(layer => layer.id === item.id) ?? item.draft ?? {
        ...makeLayer(item.kind, item.id, item.start, item.end), name: item.name, groupId: item.groupId ?? null,
      }
      return { layer, before: item.before ?? [], prepared: Boolean(prepared) }
    })
    const retry = {
      ...old, slots: slots.length ? plan.filter(item => !item.prepared).map(item => item.layer) : old.slots,
      ...(old.shotRepair && { shotRepair: { ...old.shotRepair, attempt: 0 } }),
      ...(old.modulePlan ? { fixedPreset: true } : {}),
      ...(slots.length ? { styleEffect: undefined } : {}),
      ...(old.guided && old.storyboardPlan ? {
        resumeSceneIds: old.storyboardPlan.scenes.filter(beat => slots.some(slot => slot.groupId === beat.group.id)).map(beat => beat.id),
      } : {}),
    }
    if (old.groupId) {
      const [scene] = await tx`select document from hyperframe_layer_scenes where revision_id=${revisionId} and project_id=${projectId}`
      const originalIds = new Set(old.slots.map(layer => layer.id))
      const members = validComposition(scene?.document).layers.filter((layer): layer is VisualLayer =>
        layer.kind !== 'sound' && layer.groupId === old.groupId && originalIds.has(layer.id))
      if (!members.length) throw new HyperframeError('RETRY_UNAVAILABLE', 'The starter members are no longer available.', 409)
      const latest = await tx`select ordinal from hyperframe_layer_runs where id=${row.id}`
      const newer = await newerMemberPrompts(tx, revisionId, Number(latest[0]?.ordinal), members.map(layer => layer.id))
      retry.slots = members.filter(layer => !newer.has(layer.id))
      if (!retry.slots.length) throw new HyperframeError('RETRY_UNAVAILABLE', 'Newer prompts already cover these layers.', 409)
    }
    const jobId = await enqueueLayerRun(tx, userId, projectId, revisionId, retry, old.groupId ? [] : slots.length ? plan : undefined)
    if (retry.mode === 'scene') {
      await tx`update hyperframe_projects set active_revision_id=${revisionId},updated_at=now()
        where project_id=${projectId} and active_revision_id is null`
    }
    const result = { jobId }
    await finishRequest(tx, receipt.id, projectId, result)
    return result
  })
}

async function newerMemberPrompts(tx: TransactionSql, revisionId: string, ordinal: number, ids: string[]) {
  const rows = await tx`select distinct member.id
    from hyperframe_layer_runs r cross join lateral (
      select r.target_id as id where r.request->>'groupId' is null
      union all select layer->>'id' from jsonb_array_elements(coalesce(r.request->'slots','[]')) layer
      where r.request->>'groupId' is not null
    ) member where r.revision_id=${revisionId} and r.ordinal>${ordinal} and r.request->>'mode'='change'
      and member.id=any(${ids}::text[])`
  return new Set(rows.map(row => String(row.id)))
}

export async function applyPromptResult(sql: Sql, userId: string, projectId: string, revisionId: string, input: Record<string, unknown>) {
  requireId(revisionId)
  requireId(input.runId)
  requireId(input.requestKey)
  const runId = input.runId
  const requestKey = input.requestKey
  const choices = input.choices as PromptReviewChoice[] | undefined
  if (!Array.isArray(choices) || choices.length < 1 || choices.length > MAX_LAYERS ||
    choices.some(choice => !choice || typeof choice.id !== 'string' || !Array.isArray(choice.fields) || !choice.fields.length ||
      choice.fields.some(field => typeof field !== 'string') || !choice.current || typeof choice.current !== 'object') ||
    new Set(choices.map(choice => choice.id)).size !== choices.length) {
    throw new HyperframeError('INVALID_LAYERS', 'Select the prompt changes to apply.')
  }
  return sql.begin(async tx => {
    const receipt = await reserveRequest(tx, userId, requestKey, 'apply-prompt-result', { projectId, revisionId, runId, choices })
    await lockProject(tx, userId, projectId)
    if (receipt.result) return { applied: true }
    const [row] = await tx`select s.*,r.ordinal from hyperframe_layer_scenes s join hyperframe_layer_runs r on r.revision_id=s.revision_id
      where s.revision_id=${revisionId} and s.project_id=${projectId} and r.id=${runId} for update of s`
    if (!row) notFound()
    const doc = validComposition(row.document)
    const suggestions = row.suggestions as SavedSuggestion[]
    const suggestion = suggestions.find(item => item.id === runId && !item.applied)
    if (!suggestion) notFound()
    const proposals = 'changes' in suggestion ? suggestion.changes
      : [{ before: suggestion.before, layer: suggestion.layer, fields: changedLayerFields(suggestion.before, suggestion.layer) }]
    const starter = 'changes' in suggestion ? doc.groups.find(item => item.id === suggestion.targetId) : null
    if ('changes' in suggestion && !starter) notFound()
    const newer = await newerMemberPrompts(tx, revisionId, Number(row.ordinal), choices.map(choice => choice.id))
    const applied = choices.map(choice => {
      const proposed = proposals.find(change => change.layer.id === choice.id)
      const current = doc.layers.find(layer => layer.id === choice.id && layer.groupId === proposed?.before.groupId)
      const fields = [...new Set(choice.fields)]
      if (fields.includes('start') !== fields.includes('end')) throw new HyperframeError('INVALID_LAYERS', 'Review both timing fields together.')
      if (!proposed || !current || newer.has(choice.id) || current.kind !== proposed.layer.kind ||
        fields.some(field => !proposed.fields.includes(field) || (current as unknown as Record<string, unknown>)[field] !== choice.current[field])) {
        throw new HyperframeError('STALE_PROMPT', 'The layer changed after this result. Review the latest prompt before applying changes.', 409)
      }
      const updates = Object.entries(proposed.layer).filter(([field]) => fields.includes(field))
      const layer = { ...current, ...Object.fromEntries(updates) }
      if (starter && fields.includes('start') && (layer.start < starter.start || layer.end > starter.end)) {
        throw new HyperframeError('INVALID_LAYERS', 'The proposed timing is outside the current starter.')
      }
      return { before: current, layer, fields }
    })
    const next = validComposition(mergeComposition(doc, { changes: applied.map(({ layer }) => ({ id: layer.id, value: layer })) }))
    await authorizeLayerImages(tx as unknown as Sql, userId, projectId, revisionId, next)
    const sequences = { ...row.layer_edit_sequences, ...Object.fromEntries(applied.map(item => [item.layer.id, Number(row.sequence) + 1])) }
    const resolved: SavedSuggestion = 'changes' in suggestion ? { ...suggestion, applied: true, changes: applied }
      : { ...suggestion, applied: true, before: applied[0]!.before, layer: applied[0]!.layer }
    await tx`update hyperframe_layer_scenes set document=${tx.json(json(next))},edit_version=edit_version+1,sequence=sequence+1,
      layer_edit_sequences=${tx.json(sequences)},updated_at=now(),
      suggestions=${tx.json(json(suggestions.map(item => item.id === runId ? resolved : item)))}
      where revision_id=${revisionId}`
    const result = { applied: true }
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
