import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type postgres from 'postgres'
import { freshDb, makeUser } from '../../../packages/db/test/helpers'
import exampleFilms from '../../../packages/hyperframes/assets/style-examples.json'
import { makeLayer, type LayerGroup } from '../../../packages/hyperframes/src/layers'
import { insertLayerModule } from '../../../packages/hyperframes/src/layer-modules'
import { MOTION_STYLES } from '../../../packages/hyperframes/src/motion-styles'
import { renderLayerSnapshot, listSavedVideos, retryLayerExport } from '../lib/hyperframes/exports'
import { applyPromptResult, createBlankLayerScene, forkLayerScene, getLayerScene, promptLayer, retryLayerRun, saveLayerEdit } from '../lib/hyperframes/layers'
import { layerDelta } from '../components/hyperframes/layerEditorClient'
import { createHyperframeProject, getHyperframeProject, saveHyperframeDraft } from '../lib/hyperframes/projects'
import { submitHyperframeRevision } from '../lib/hyperframes/revisions'
import { DEFAULT_DRAFT } from '../lib/hyperframes/types'
import { validateDraft } from '../lib/hyperframes/validation'
import { revisionStatus } from '../components/hyperframes/RevisionHistory'
import { sameDraft } from '../components/hyperframes/useHyperframeProject'

let sql: postgres.Sql
let owner: string
let visitor: string

beforeAll(async () => {
  sql = await freshDb('0011')
  for (const migration of ['0012_hyperframe_generation_progress', '0013_hyperframe_generation_estimates',
    '0014_hyperframe_stream_milestones', '0015_luna_generation_estimate']) {
    await sql.unsafe(readFileSync(new URL(`../../../packages/db/migrations/${migration}.sql`, import.meta.url), 'utf8'))
  }
  owner = await makeUser(sql, 'layers-owner@example.test')
  visitor = await makeUser(sql, 'layers-visitor@example.test')
}, 120_000)
afterAll(async () => { await sql?.end() })

test('a motion style is optional and mutually exclusive with starter layouts', () => {
  expect(validateDraft(DEFAULT_DRAFT)).toEqual(DEFAULT_DRAFT)
  for (const fields of [
    { motionStyleId: 'unknown' },
    { motionStyleId: 'animation-diagram', starterId: 'blockframe' },
    { motionStyleId: 'animation-diagram', layerStyleId: 'caption-news' },
    { motionStyleId: 'editorial-cutout', generationMode: 'modules' },
  ]) expect(() => validateDraft({ ...DEFAULT_DRAFT, ...fields })).toThrow(expect.objectContaining({ code: 'INVALID_STYLE' }))
})

test('drafts default to prompt refinement and preserve an explicit opt-out', () => {
  const off = { ...DEFAULT_DRAFT, refinePrompts: false }
  expect(validateDraft(off)).toEqual(off)
  expect(sameDraft(DEFAULT_DRAFT, { ...DEFAULT_DRAFT, refinePrompts: true })).toBe(true)
  expect(sameDraft(DEFAULT_DRAFT, off)).toBe(false)
  expect(() => validateDraft({ ...DEFAULT_DRAFT, refinePrompts: 'false' })).toThrow(expect.objectContaining({ code: 'INVALID_DRAFT' }))
})

test.each(Object.entries(exampleFilms))('queues the exact %s film when generating a new version', async (id, film) => {
  const motionStyle = MOTION_STYLES.find(style => style.id === id)
  const selection = motionStyle ? { motionStyleId: motionStyle.id } : { styleProfileId: id }
  const { projectId } = await createHyperframeProject(sql, owner, randomUUID())
  const { revisionId } = await submitHyperframeRevision(sql, owner, projectId, {
    draft: { ...DEFAULT_DRAFT, prompt: 'video penjelasan prinsip ekonomi demand supply', ...selection },
    expectedVersion: 0, requestKey: randomUUID(),
  })
  const [row] = await sql`select request from hyperframe_layer_runs where revision_id=${revisionId}`
  expect(row?.request).toMatchObject({
    guided: true, actionDirection: true, refinePrompts: true, slots: [], briefPlanner: 1,
    referenceArt: 1, referenceDigest: film.sourceDigest, profile: { id, version: 1 },
    ...(motionStyle && selection),
  })
  const project = await getHyperframeProject(sql, owner, projectId)
  expect(project.draft).toMatchObject(selection)
  expect(project.revisions[0]?.input).toMatchObject(selection)
})

test('polling and manual retry retain ready shots and their edit while continuing the locked outline', async () => {
  const { projectId } = await createHyperframeProject(sql, owner, randomUUID())
  const { revisionId } = await submitHyperframeRevision(sql, owner, projectId, {
    draft: { ...DEFAULT_DRAFT, prompt: 'iklankan kopi pagi', motionStyleId: 'editorial-cutout' },
    expectedVersion: 0, requestKey: randomUUID(),
  })
  const first = await getLayerScene(sql, owner, projectId, revisionId)
  const runId = first.generation!.scene!.runId
  const outline = [{ id: 'opening', name: 'Opening', start: 0, end: 90 },
    { id: 'close', name: 'Close', start: 90, end: first.document.output.duration * 30 }]
  const group: LayerGroup = { id: 'scene-close', name: 'Close', styleId: 'editorial-cutout',
    scene: true, start: outline[1]!.start, end: outline[1]!.end, presentation: 'separate', x: 0, y: 0, scale: 1, opacity: 1, hidden: false }
  const layer = { ...makeLayer('shape', 'scene-close-cup', group.start, group.end), name: 'Edited cup', groupId: group.id }
  await sql`update hyperframe_layer_scenes set state='generating',
    document=${sql.json(JSON.parse(JSON.stringify({ ...first.document, groups: [group], layers: [layer] })))},
    sequence=sequence+1 where revision_id=${revisionId}`
  const progress = { outline, attempt: 2, limit: 3, approved: { close: {} } }
  await sql`update hyperframe_layer_runs set status='running', request=request || ${sql.json({ shotRepair: progress })} where id=${runId}`
  const partial = await getLayerScene(sql, owner, projectId, revisionId, first.sequence, true, first.generation?.cursor)
  expect(partial?.generation?.scene?.shotRepair).toMatchObject({
    attempt: 2, shots: [{ id: 'scene-opening', state: 'pending' }, { id: 'scene-close', state: 'ready' }],
  })
  await sql`update hyperframe_layer_runs set status='failed' where id=${runId}`
  await sql`update hyperframe_layer_scenes set state='failed' where revision_id=${revisionId}`
  const failed = await getLayerScene(sql, owner, projectId, revisionId)
  expect(failed.generation?.scene).toMatchObject({ retryable: true,
    shotRepair: { shots: [{ state: 'failed' }, { state: 'ready' }] } })
  await retryLayerRun(sql, owner, projectId, revisionId, runId, randomUUID())
  const retry = await getLayerScene(sql, owner, projectId, revisionId)
  expect(retry.document).toEqual(partial?.document)
  expect(retry.generation?.scene).toMatchObject({ stage: 'queued',
    shotRepair: { attempt: 0, shots: [{ state: 'pending' }, { state: 'ready' }] } })
  const [saved] = await sql`select request from hyperframe_layer_runs where id=${retry.generation!.scene!.runId}`
  expect(saved?.request).toMatchObject({ shotRepair: { ...progress, attempt: 0 } })
})

test('a starter prompt captures exactly its current members and leaves the timeline editable', async () => {
  const { projectId } = await createHyperframeProject(sql, owner, randomUUID())
  const { revisionId } = await createBlankLayerScene(sql, owner, projectId, DEFAULT_DRAFT, randomUUID())
  const blank = await getLayerScene(sql, owner, projectId, revisionId)
  const starter = insertLayerModule(blank.document, 'takeaway', 'close', 12, 'grouped')
  const unrelated = makeLayer('text', 'other', 0, 90)
  await saveLayerEdit(sql, owner, projectId, revisionId, { expectedVersion: 0, ...layerDelta(blank.document, {
    ...starter, layers: [...starter.layers, unrelated],
  }) })
  const off = await saveHyperframeDraft(sql, owner, projectId, { ...DEFAULT_DRAFT, refinePrompts: false }, 0)
  expect(off.draft.refinePrompts).toBe(false)
  const { layerId: targetId, jobId } = await promptLayer(sql, owner, projectId, revisionId, {
    groupId: 'close-style', prompt: 'Shorten the takeaway', requestKey: randomUUID(),
  })
  expect(targetId).toBe('close-style')
  const [row] = await sql`select r.request from hyperframe_layer_runs r join jobs j on j.payload->>'run_id'=r.id::text where j.id=${jobId}`
  expect(row?.request.refinePrompts).toBe(false)
  expect(row?.request.slots.map((layer: { id: string }) => layer.id)).toEqual(starter.layers.map(layer => layer.id))
  const working = await getLayerScene(sql, owner, projectId, revisionId)
  expect(working.generation?.byLayer['close-style']?.stage).toBe('queued')
  expect(working.document.layers.map(layer => layer.id)).toContain('other')
})

test('layer prompts use the current checkbox value and keep it when the run is retried', async () => {
  const { projectId } = await createHyperframeProject(sql, owner, randomUUID())
  const { revisionId } = await createBlankLayerScene(sql, owner, projectId, DEFAULT_DRAFT, randomUUID())
  const input = { requestKey: randomUUID(), kind: 'text', prompt: 'Add Klipmatic', refinePrompts: false }
  const { layerId } = await promptLayer(sql, owner, projectId, revisionId, input)
  const [first] = await sql`select id,request from hyperframe_layer_runs where revision_id=${revisionId}`
  expect(first?.request).toMatchObject({ refinePrompts: false, prompt: input.prompt })
  const scene = await getLayerScene(sql, owner, projectId, revisionId)
  const pending = scene.pending.map(layer => ({ ...layer, status: 'failed' }))
  await sql`update hyperframe_layer_scenes set pending=${sql.json(JSON.parse(JSON.stringify(pending)))} where revision_id=${revisionId}`
  await sql`update hyperframe_layer_runs set status='failed' where id=${first!.id}`
  await saveHyperframeDraft(sql, owner, projectId, { ...DEFAULT_DRAFT, refinePrompts: true }, 0)
  await retryLayerRun(sql, owner, projectId, revisionId, String(first!.id), randomUUID())
  const [retry] = await sql`select request from hyperframe_layer_runs where revision_id=${revisionId} order by ordinal desc limit 1`
  expect(retry?.request).toMatchObject({ refinePrompts: false, slots: [{ id: layerId, kind: 'text' }] })
})

test('generation with starters freezes the catalog and clones the authored base into a new revision', async () => {
  const { projectId } = await createHyperframeProject(sql, owner, randomUUID())
  const { revisionId: base } = await createBlankLayerScene(sql, owner, projectId, DEFAULT_DRAFT, randomUUID())
  const before = (await getLayerScene(sql, owner, projectId, base)).document
  const authored = insertLayerModule(before, 'kinetic-title', 'original', 10, 'grouped')
  await saveLayerEdit(sql, owner, projectId, base, { expectedVersion: 0, ...layerDelta(before, authored) })
  const result = await submitHyperframeRevision(sql, owner, projectId, {
    draft: { ...DEFAULT_DRAFT, prompt: 'Add a comparison of ice and water', baseRevisionId: base, generationMode: 'modules' },
    expectedVersion: 0, requestKey: randomUUID(),
  })
  expect(result.revisionId).not.toBe(base)
  expect((await getLayerScene(sql, owner, projectId, result.revisionId)).document).toEqual(authored)
  const [row] = await sql`select request from hyperframe_layer_runs where revision_id=${result.revisionId}`
  expect(row?.request.moduleCatalog.version).toBe(1)
  expect(row?.request.moduleCatalog.entries.map((entry: { id: string }) => entry.id)).toContain('comparison')
})

test('a newer starter prompt supersedes an unresolved single-member suggestion', async () => {
  const { projectId } = await createHyperframeProject(sql, owner, randomUUID())
  const { revisionId } = await createBlankLayerScene(sql, owner, projectId, DEFAULT_DRAFT, randomUUID())
  const initial = await getLayerScene(sql, owner, projectId, revisionId)
  const starter = insertLayerModule(initial.document, 'takeaway', 'close', 12, 'grouped')
  const before = starter.layers.find(layer => layer.kind === 'text')!
  await saveLayerEdit(sql, owner, projectId, revisionId, { expectedVersion: 0, ...layerDelta(initial.document, starter) })
  await promptLayer(sql, owner, projectId, revisionId, { targetId: before.id, prompt: 'Older request', requestKey: randomUUID() })
  const [run] = await sql`select id from hyperframe_layer_runs where revision_id=${revisionId} and target_id=${before.id}`
  const proposed = { ...before, text: 'Older result' }
  await sql`update hyperframe_layer_scenes set suggestions=${sql.json(JSON.parse(JSON.stringify([{ id: run!.id, targetId: before.id, before, layer: proposed, applied: false }])))}
    where revision_id=${revisionId}`
  await promptLayer(sql, owner, projectId, revisionId, { groupId: 'close-style', prompt: 'Newer request', requestKey: randomUUID() })
  expect((await getLayerScene(sql, owner, projectId, revisionId)).suggestions).toEqual([])
  await expect(applyPromptResult(sql, owner, projectId, revisionId, {
    runId: run!.id, requestKey: randomUUID(),
    choices: [{ id: before.id, fields: ['text'], current: { text: 'The takeaway' } }],
  })).rejects.toMatchObject({ code: 'STALE_PROMPT' })
})

test('saving a transition preserves other scene cuts and validates its target pair', async () => {
  const { projectId } = await createHyperframeProject(sql, owner, randomUUID())
  const { revisionId } = await createBlankLayerScene(sql, owner, projectId, DEFAULT_DRAFT, randomUUID())
  const groups: LayerGroup[] = ['open', 'middle', 'close'].map((id, index) => ({ id, name: id, scene: true, styleId: 'auto',
    presentation: 'grouped', start: index * 100, end: index * 100 + 100, x: 0, y: 0, scale: 1, opacity: 1, hidden: false }))
  const saved = await saveLayerEdit(sql, owner, projectId, revisionId, { expectedVersion: 0, changes: [], groups })
  const first = { fromGroupId: 'open', toGroupId: 'middle', style: 'wipe' as const, durationFrames: 12 }
  const second = { fromGroupId: 'middle', toGroupId: 'close', style: 'fade-through-color' as const, durationFrames: 9 }
  const updated = await saveLayerEdit(sql, owner, projectId, revisionId, {
    expectedVersion: saved.version, changes: [], transitionChanges: [{ ...first, value: first }, { ...second, value: second }],
  })
  await expect(saveLayerEdit(sql, owner, projectId, revisionId, {
    expectedVersion: updated.version, changes: [], transitionChanges: [{ ...first, value: second }],
  })).rejects.toMatchObject({ code: 'INVALID_LAYERS' })
  await saveLayerEdit(sql, owner, projectId, revisionId, {
    expectedVersion: updated.version, changes: [], transitionChanges: [{ ...first, value: null }],
  })
  expect((await getLayerScene(sql, owner, projectId, revisionId)).document.sceneTransitions).toEqual([second])
})

test('saving a trim preserves layer content published after the edit was started', async () => {
  const { projectId } = await createHyperframeProject(sql, owner, randomUUID())
  const { revisionId } = await createBlankLayerScene(sql, owner, projectId, DEFAULT_DRAFT, randomUUID())
  const headline = makeLayer('text', 'headline', 0, 150)
  const initial = await getLayerScene(sql, owner, projectId, revisionId)
  const baseline = await saveLayerEdit(sql, owner, projectId, revisionId, {
    expectedVersion: initial.version, changes: [{ id: headline.id, value: headline }],
  })
  const trimmed = { ...baseline.document, layers: [{ ...headline, end: 90 }] }
  const generated = { ...headline, text: 'Generated headline', start: 110 }
  const caption = makeLayer('text', 'caption', 0, 150)
  const updated = { ...baseline.document, layers: [generated, caption] }
  await sql`update hyperframe_layer_scenes set document=${sql.json(JSON.parse(JSON.stringify(updated)))}, sequence=sequence+1
    where revision_id=${revisionId}`

  const saved = await saveLayerEdit(sql, owner, projectId, revisionId, {
    ...layerDelta(baseline.document, trimmed), expectedVersion: baseline.version,
  })
  expect(saved.document.layers).toEqual([{ ...generated, start: headline.start, end: 90 }, caption])
})

test('generation and scoped prompts reserve editable rows without creating MP4 work', async () => {
  const { projectId } = await createHyperframeProject(sql, owner, randomUUID())
  const { revisionId } = await submitHyperframeRevision(sql, owner, projectId, {
    draft: { ...DEFAULT_DRAFT, prompt: 'Berita pagi', layerStyleId: 'caption-news', layerPresentation: 'grouped' },
    requestKey: randomUUID(), expectedVersion: 0,
  })
  const scene = await getLayerScene(sql, owner, projectId, revisionId)
  expect(await getLayerScene(sql, owner, projectId, revisionId, scene.sequence)).toBeNull()
  await sql`select report_worker_capacity('layer-fixture',array['hyperframes_layers'],null,true)`
  expect((await getLayerScene(sql, owner, projectId, revisionId, scene.sequence, true))?.workerProgress).toMatchObject({
    availability: { available: 1, state: 'available' }, timedOut: false,
  })
  expect(scene.document.groups[0]?.presentation).toBe('grouped')
  expect(scene.document.layers.some(layer => layer.kind === 'shape')).toBe(true)
  expect(scene.pending.some(layer => layer.kind === 'effect')).toBe(true)
  expect(scene.pending.every(layer => !('prepared' in layer))).toBe(true)
  const input = { requestKey: randomUUID(), kind: 'text', prompt: 'Jam buka', frame: 25 }
  const queued = await promptLayer(sql, owner, projectId, revisionId, input)
  expect(await promptLayer(sql, owner, projectId, revisionId, input)).toEqual(queued)
  expect((await getLayerScene(sql, owner, projectId, revisionId)).pending).toContainEqual(expect.objectContaining({
    id: queued.layerId, kind: 'text', start: 25, status: 'pending',
  }))
  expect((await getLayerScene(sql, owner, projectId, revisionId, scene.sequence))?.sequence).toBeGreaterThan(scene.sequence)
  expect(await sql`select type from jobs where project_id=${projectId}`).toEqual([{ type: 'hyperframes_layers' }, { type: 'hyperframes_layers' }])
  expect(await listSavedVideos(sql, owner, projectId)).toEqual([])
  await expect(getLayerScene(sql, visitor, projectId, revisionId)).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('passes the selected film grain style to guided generation', async () => {
  const { projectId } = await createHyperframeProject(sql, owner, randomUUID())
  const { revisionId } = await submitHyperframeRevision(sql, owner, projectId, {
    draft: { ...DEFAULT_DRAFT, prompt: 'Film grain title', layerStyleId: 'analog-film' }, requestKey: randomUUID(), expectedVersion: 0,
  })
  const [run] = await sql`select request from hyperframe_layer_runs where revision_id=${revisionId}`
  expect(run?.request).toMatchObject({ guided: true, styleEffect: { effect: 'grain' } })
  expect((await getLayerScene(sql, owner, projectId, revisionId)).document.layers).toEqual([])
})

test('marks a ready revision as editable before any render and removes late-arriving group children', async () => {
  const { projectId } = await createHyperframeProject(sql, owner, randomUUID())
  const { revisionId } = await submitHyperframeRevision(sql, owner, projectId, {
    draft: { ...DEFAULT_DRAFT, prompt: 'Berita sore', layerStyleId: 'caption-news', layerPresentation: 'grouped' },
    requestKey: randomUUID(), expectedVersion: 0,
  })
  const scene = await getLayerScene(sql, owner, projectId, revisionId)
  const child = makeLayer('text', 'late', 20, 100)
  await sql`update hyperframe_layer_scenes set state='ready',sequence=sequence+1,document=${sql.json(JSON.parse(JSON.stringify({
    ...scene.document, layers: [...scene.document.layers, { ...child, groupId: scene.document.groups[0]!.id }],
  })))} where revision_id=${revisionId}`
  const revision = (await getHyperframeProject(sql, owner, projectId)).revisions[0]!
  expect(revisionStatus(revision)).toBe('Layers ready')
  expect(revisionStatus({ ...revision, layered: false })).toBe('Ready to render')
  const saved = await saveLayerEdit(sql, owner, projectId, revisionId, {
    expectedVersion: scene.version, changes: scene.document.layers.map(layer => ({ id: layer.id, value: null })), groups: [],
  })
  expect(saved.document.layers).toEqual([])
  expect(saved.pending).toEqual([])
  const [attempt] = await sql`select slots, ready_count from hyperframe_layer_run_attempts where run_id=${scene.pending[0]!.runId}`
  expect(attempt!.ready_count).toBe(0)
  expect(attempt!.slots.map((slot: { reason: string }) => slot.reason)).toEqual(scene.pending.map(() => 'group_removed'))
})

test('manual skeleton edits and scoped prompts preserve other pending layers without rendering', async () => {
  const { projectId } = await createHyperframeProject(sql, owner, randomUUID())
  const { revisionId } = await submitHyperframeRevision(sql, owner, projectId, {
    draft: { ...DEFAULT_DRAFT, prompt: 'A short morning report', layerStyleId: 'caption-news' },
    requestKey: randomUUID(), expectedVersion: 0,
  })
  const scene = await getLayerScene(sql, owner, projectId, revisionId)
  const skeleton = scene.pending.find(item => item.kind === 'text')!
  expect(skeleton.draft).toMatchObject({ id: skeleton.id, groupId: skeleton.groupId })
  const manual = { ...skeleton.draft!, hidden: true, end: skeleton.end - 5 }
  const saved = await saveLayerEdit(sql, owner, projectId, revisionId, {
    expectedVersion: scene.version, changes: [{ id: skeleton.id, value: manual }],
  })
  expect(saved.pending.map(item => item.id)).toEqual(scene.pending.filter(item => item.id !== skeleton.id).map(item => item.id))
  expect(saved.document.layers.find(item => item.id === skeleton.id)).toEqual(manual)
  const [attempt] = await sql`select slots, ready_count from hyperframe_layer_run_attempts where run_id=${skeleton.runId}`
  expect(attempt).toMatchObject({ ready_count: 0, slots: expect.arrayContaining([
    expect.objectContaining({ id: skeleton.id, state: 'skipped', reason: 'manual_takeover' }),
  ]) })

  const prompt = await promptLayer(sql, owner, projectId, revisionId, {
    requestKey: randomUUID(), targetId: skeleton.id, prompt: 'Make the headline shorter',
  })
  expect(prompt.layerId).toBe(skeleton.id)
  const active = await getLayerScene(sql, owner, projectId, revisionId)
  expect(active.document.layers.find(item => item.id === skeleton.id)).toEqual(manual)
  expect(active.pending).toContainEqual(expect.objectContaining({ id: skeleton.id, status: 'pending' }))
  const revised = await saveLayerEdit(sql, owner, projectId, revisionId, {
    expectedVersion: active.version, changes: [{ id: skeleton.id, value: { ...manual, hidden: false } }],
  })
  expect(revised.pending).toEqual(active.pending)
  expect(await sql`select type from jobs where project_id=${projectId}`).toEqual([{ type: 'hyperframes_layers' }, { type: 'hyperframes_layers' }])
})

test('a newer prompt owns its layer without superseding a different layer', async () => {
  const { projectId } = await createHyperframeProject(sql, owner, randomUUID())
  const { revisionId } = await createBlankLayerScene(sql, owner, projectId, DEFAULT_DRAFT, randomUUID())
  const headline = makeLayer('text', 'headline', 30, 180)
  const caption = makeLayer('text', 'caption', 0, 180)
  await saveLayerEdit(sql, owner, projectId, revisionId, { expectedVersion: 0, changes: [headline, caption].map(value => ({ id: value.id, value })) })
  const send = (targetId: string, prompt: string) => promptLayer(sql, owner, projectId, revisionId, { requestKey: randomUUID(), targetId, prompt })
  const older = await send('headline', 'Make it bold')
  const independent = await send('caption', 'Improve contrast')
  const newer = await send('headline', 'Make it italic')
  const statuses = await sql`select j.id, a.outcome, a.slots from jobs j join hyperframe_layer_run_attempts a
    on j.payload->>'run_id'=a.run_id::text where j.project_id=${projectId}`
  expect(statuses.find(status => status.id === older.jobId)).toMatchObject({
    outcome: 'superseded', slots: [expect.objectContaining({ id: 'headline', state: 'skipped', reason: 'superseded' })],
  })
  expect(statuses.find(status => status.id === independent.jobId)?.outcome).toBeNull()
  expect(statuses.find(status => status.id === newer.jobId)?.outcome).toBeNull()
  expect((await getLayerScene(sql, owner, projectId, revisionId)).pending.map(slot => slot.id)).toEqual(['caption', 'headline'])
})

test('the editor reads prompt milestones without a scene sequence change', async () => {
  const { projectId } = await createHyperframeProject(sql, owner, randomUUID())
  const { revisionId } = await createBlankLayerScene(sql, owner, projectId, DEFAULT_DRAFT, randomUUID())
  const queued = await promptLayer(sql, owner, projectId, revisionId, {
    requestKey: randomUUID(), kind: 'text', prompt: 'Add a title',
  })
  const first = await getLayerScene(sql, owner, projectId, revisionId)
  const run = first.generation?.byLayer[queued.layerId]
  expect(run).toMatchObject({ stage: 'queued', readyCount: 0, eta: null })
  await sql`select record_layer_generation_stage(${run!.runId},1,'dispatched',140)`
  const updated = await getLayerScene(sql, owner, projectId, revisionId, first.sequence, true, first.generation?.cursor)
  expect(updated?.sequence).toBe(first.sequence)
  expect(updated?.generation?.byLayer[queued.layerId]).toMatchObject({ stage: 'waiting_for_ai', runId: run!.runId })
  await sql`update jobs set status='running',attempts=1,locked_by='fixture',locked_at=now(),
    worker_deadline_at=now()+interval '60 seconds' where id=${queued.jobId}`
  await sql`update hyperframe_layer_run_attempts set eta_lower_at=now()+interval '3 seconds',eta_upper_at=now()+interval '30 seconds'
    where run_id=${run!.runId} and attempt=1`
  expect((await getLayerScene(sql, owner, projectId, revisionId)).generation?.byLayer[queued.layerId]?.eta).toBeNull()
  await sql`update hyperframe_layer_run_attempts set luna_estimate_at=now(),
    luna_lower_at=now()+interval '5 seconds',luna_upper_at=now()+interval '10 seconds' where run_id=${run!.runId} and attempt=1`
  const live = await getLayerScene(sql, owner, projectId, revisionId, first.sequence, true, updated?.generation?.cursor)
  expect(live?.sequence).toBe(first.sequence)
  expect(live?.generation?.byLayer[queued.layerId]?.eta?.source).toBe('luna')
  await sql`update jobs set worker_deadline_at=now()-interval '1 second' where id=${queued.jobId}`
  const expired = await getLayerScene(sql, owner, projectId, revisionId)
  expect(expired.generation?.byLayer[queued.layerId]).toMatchObject({ stage: 'timed_out', eta: null, retryable: true })
  await expect(getLayerScene(sql, visitor, projectId, revisionId)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await sql`update hyperframe_layer_runs set status='done' where id=${run!.runId}`
  await sql`update hyperframe_layer_scenes set pending='[]' where revision_id=${revisionId}`
  const done = await getLayerScene(sql, owner, projectId, revisionId, first.sequence, true, updated?.generation?.cursor)
  expect(done).not.toBeNull()
  expect(done!.sequence).toBe(first.sequence)
  expect(done!.generation?.byLayer[queued.layerId]).toBeUndefined()
})

test('resuming a scene retries its unfinished rows after a later scoped failure', async () => {
  const { projectId } = await createHyperframeProject(sql, owner, randomUUID())
  const { revisionId } = await submitHyperframeRevision(sql, owner, projectId, {
    draft: { ...DEFAULT_DRAFT, prompt: 'Kabar pagi', layerStyleId: 'caption-news' },
    requestKey: randomUUID(), expectedVersion: 0,
  })
  const before = await getLayerScene(sql, owner, projectId, revisionId)
  await promptLayer(sql, owner, projectId, revisionId, { requestKey: randomUUID(), kind: 'text', prompt: 'Kabar jam dua' })
  const full = await getLayerScene(sql, owner, projectId, revisionId)
  const unfinished = before.pending.find(item => item.kind === 'text')!
  const newer = full.pending.find(item => item.runId !== unfinished.runId)!
  await sql`update hyperframe_layer_runs set status='failed' where revision_id=${revisionId}`
  await sql`update hyperframe_projects set active_revision_id=null where project_id=${projectId}`
  await sql`update hyperframe_layer_scenes set state='failed',pending=${sql.json(JSON.parse(JSON.stringify([
    { ...unfinished, status: 'failed' }, { ...newer, status: 'failed' },
  ])))} where revision_id=${revisionId}`
  const retryKey = randomUUID()
  const retry = await retryLayerRun(sql, owner, projectId, revisionId, null, retryKey)
  const after = await getLayerScene(sql, owner, projectId, revisionId)
  expect(after.pending.find(item => item.id === unfinished.id)).toMatchObject({ status: 'pending' })
  expect(after.pending.find(item => item.id === newer.id)).toMatchObject({ status: 'failed', runId: newer.runId })
  expect((await getHyperframeProject(sql, owner, projectId)).activeRevisionId).toBe(revisionId)
  await expect(retryLayerRun(sql, owner, projectId, revisionId, null, retryKey)).resolves.toEqual(retry)
  await expect(retryLayerRun(sql, owner, projectId, revisionId, unfinished.runId, randomUUID()))
    .rejects.toMatchObject({ code: 'RETRY_UNAVAILABLE' })
  await expect(retryLayerRun(sql, owner, projectId, revisionId, null, randomUUID()))
    .rejects.toMatchObject({ code: 'RETRY_UNAVAILABLE' })
})

test('a timeout after the last publication does not offer generation again', async () => {
  const { projectId } = await createHyperframeProject(sql, owner, randomUUID())
  const { revisionId } = await submitHyperframeRevision(sql, owner, projectId, {
    draft: { ...DEFAULT_DRAFT, prompt: 'A single title' }, requestKey: randomUUID(), expectedVersion: 0,
  })
  const before = await getLayerScene(sql, owner, projectId, revisionId)
  const runId = before.generation!.scene!.runId
  const title = makeLayer('text', 'title', 0, 140)
  const [job] = await sql`update jobs set status='running',attempts=1,locked_at=now(),locked_by='timeout-fixture',
    worker_deadline_at=now() - interval '1 second' where payload->>'run_id'=${runId} returning id`
  await sql.begin(async tx => {
    await tx`select record_layer_generation_slots(${runId},1,'[{"id":"title"}]','[{"id":"title","state":"ready"}]')`
    await tx`update hyperframe_layer_scenes set state='generating',document=${tx.json(JSON.parse(JSON.stringify({
      ...before.document, layers: [title],
    })))},pending='[]' where revision_id=${revisionId}`
    await tx`update hyperframe_layer_runs set status='running' where id=${runId}`
  })
  expect((await getLayerScene(sql, owner, projectId, revisionId)).generation?.scene?.retryable).toBe(false)
  await sql`select status from settle_worker_job(${job!.id},'JOB_EXECUTION_TIMEOUT')`
  const scene = await getLayerScene(sql, owner, projectId, revisionId)
  expect(scene.document.layers).toEqual([title])
  expect(scene.generation!.scene).toMatchObject({ stage: 'failed', readyCount: 1, retryable: false })
  await expect(retryLayerRun(sql, owner, projectId, revisionId, runId, randomUUID()))
    .rejects.toMatchObject({ code: 'RETRY_UNAVAILABLE' })
  expect(await sql`select id from jobs where project_id=${projectId}`).toHaveLength(1)
})

test('a scene can restart before it accepts a plan', async () => {
  const { projectId } = await createHyperframeProject(sql, owner, randomUUID())
  const { revisionId } = await submitHyperframeRevision(sql, owner, projectId, {
    draft: { ...DEFAULT_DRAFT, prompt: 'A new scene' }, requestKey: randomUUID(), expectedVersion: 0,
  })
  const initial = await getLayerScene(sql, owner, projectId, revisionId)
  const runId = initial.generation!.scene!.runId
  await sql`select settle_hyperframe_layer_failure(${runId},${revisionId},${projectId},'Interrupted')`
  expect((await getLayerScene(sql, owner, projectId, revisionId)).generation!.scene).toMatchObject({
    stage: 'failed', slots: null, retryable: true,
  })
  await retryLayerRun(sql, owner, projectId, revisionId, runId, randomUUID())
  expect((await getLayerScene(sql, owner, projectId, revisionId)).generation!.scene).toMatchObject({ stage: 'queued', slots: null })
})

test('retrying a scene reuses a prepared effect when its target will be regenerated', async () => {
  const { projectId } = await createHyperframeProject(sql, owner, randomUUID())
  const { revisionId } = await submitHyperframeRevision(sql, owner, projectId, {
    draft: { ...DEFAULT_DRAFT, prompt: 'A bouncing title' }, requestKey: randomUUID(), expectedVersion: 0,
  })
  const initial = await getLayerScene(sql, owner, projectId, revisionId)
  const runId = initial.generation!.scene!.runId
  const title = makeLayer('text', 'title', 0, 140)
  const effect = { ...makeLayer('effect', 'bounce', 0, 140), effect: 'bounce', targetId: title.id }
  await sql`select record_layer_generation_slots(${runId},1,'[{"id":"title"},{"id":"bounce","dependencyId":"title"}]','[]')`
  await sql`update hyperframe_layer_scenes set pending=${sql.json(JSON.parse(JSON.stringify([
    { ...title, status: 'pending', runId, before: [effect.id] },
    { ...effect, status: 'pending', runId, before: [], prepared: effect },
  ])))} where revision_id=${revisionId}`
  await sql`select settle_hyperframe_layer_failure(${runId},${revisionId},${projectId},'Interrupted')`
  const { jobId } = (await retryLayerRun(sql, owner, projectId, revisionId, runId, randomUUID())) as { jobId: string }
  const [run] = await sql`select r.request,s.pending from jobs j
    join hyperframe_layer_runs r on r.id::text=j.payload->>'run_id'
    join hyperframe_layer_scenes s on s.revision_id=r.revision_id where j.id=${jobId}`
  expect(run?.request.slots.map((layer: { id: string }) => layer.id)).toEqual([title.id])
  expect(run?.pending).toMatchObject([{ id: title.id, status: 'pending' }, { id: effect.id, status: 'pending', prepared: effect }])
})

test('manual snapshots include unsaved edits and remain immutable across saves and explicit retries', async () => {
  const { projectId } = await createHyperframeProject(sql, owner, randomUUID())
  const { revisionId } = await submitHyperframeRevision(sql, owner, projectId, {
    draft: { ...DEFAULT_DRAFT, prompt: 'Kopi pagi' }, requestKey: randomUUID(), expectedVersion: 0,
  })
  const scene = await getLayerScene(sql, owner, projectId, revisionId)
  const headline = { ...makeLayer('text', 'headline', 0, 300), text: 'Draf di editor' }
  const request = { requestKey: randomUUID(), document: { ...scene.document, layers: [headline] } }
  const [first, repeated] = await Promise.all([
    renderLayerSnapshot(sql, owner, projectId, revisionId, request),
    renderLayerSnapshot(sql, owner, projectId, revisionId, request),
  ])
  expect(repeated).toEqual(first)
  expect((await getLayerScene(sql, owner, projectId, revisionId)).document.layers).toEqual([])
  const saved = await saveLayerEdit(sql, owner, projectId, revisionId, {
    expectedVersion: scene.version, changes: [{ id: headline.id, value: { ...headline, text: 'Edit berikutnya' } }],
  })
  await expect(saveLayerEdit(sql, owner, projectId, revisionId, {
    expectedVersion: scene.version, changes: [],
  })).rejects.toMatchObject({ code: 'LAYER_CONFLICT' })
  const fork = await forkLayerScene(sql, owner, projectId, revisionId, { ...request, requestKey: randomUUID() })
  expect((await getLayerScene(sql, owner, projectId, fork.revisionId)).document).toEqual(request.document)
  expect(saved.document.layers).toContainEqual(expect.objectContaining({ text: 'Edit berikutnya' }))
  const [exported] = await sql`select snapshot from hyperframe_exports where id=${first.exportId}`
  expect(exported!.snapshot).toEqual(request.document)
  await expect(sql`update hyperframe_exports set snapshot='{}' where id=${first.exportId}`).rejects.toThrow('immutable')
  expect(await listSavedVideos(sql, visitor, projectId)).toEqual([])
  await expect(renderLayerSnapshot(sql, visitor, projectId, revisionId, { ...request, requestKey: randomUUID() })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await sql`update hyperframe_exports set status='failed' where id=${first.exportId}`
  expect(await renderLayerSnapshot(sql, owner, projectId, revisionId, { ...request, requestKey: randomUUID() })).toEqual(first)
  expect(await sql`select id from jobs where project_id=${projectId} and type='hyperframes_export'`).toHaveLength(1)
  await retryLayerExport(sql, owner, projectId, first.exportId, randomUUID())
  expect(await sql`select id from jobs where project_id=${projectId} and type='hyperframes_export'`).toHaveLength(2)
}, 30_000)

test('enqueues a catalog profile and a new brief as a blank composition', async () => {
  const { projectId } = await createHyperframeProject(sql, owner, randomUUID())
  const styleProfileId = 'doorless-machine-cutaway-3d'
  const draft = { ...DEFAULT_DRAFT, prompt: 'A zipper closes from the rear', styleProfileId, refinePrompts: false }
  const { revisionId } = await submitHyperframeRevision(sql, owner, projectId, {
    draft, expectedVersion: 0, requestKey: randomUUID(),
  })
  const [row] = await sql`select request from hyperframe_layer_runs where revision_id=${revisionId}`
  expect(row?.request).toMatchObject({
    prompt: draft.prompt, slots: [], guided: true, briefPlanner: 1, profile: { id: styleProfileId, version: 1 },
    refinePrompts: false, referenceArt: 1,
  })
  const project = await getHyperframeProject(sql, owner, projectId)
  expect(project.draft).toMatchObject({ styleProfileId, refinePrompts: false })
  expect(project.revisions[0]?.input).toMatchObject({ styleProfileId, refinePrompts: false })
  const scene = await getLayerScene(sql, owner, projectId, revisionId)
  expect(scene.document.layers).toEqual([])
  expect(() => validateDraft({ ...draft, motionStyleId: 'editorial-cutout' })).toThrow(expect.objectContaining({ code: 'INVALID_STYLE' }))
})
