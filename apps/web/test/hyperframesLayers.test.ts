import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type postgres from 'postgres'
import { freshDb, makeUser } from '../../../packages/db/test/helpers'
import { makeLayer } from '../../../packages/hyperframes/src/layers'
import { renderLayerSnapshot, listSavedVideos, retryLayerExport } from '../lib/hyperframes/exports'
import { createBlankLayerScene, forkLayerScene, getLayerScene, promptLayer, retryLayerRun, saveLayerEdit } from '../lib/hyperframes/layers'
import { layerDelta } from '../components/hyperframes/layerEditorClient'
import { createHyperframeProject, getHyperframeProject } from '../lib/hyperframes/projects'
import { submitHyperframeRevision } from '../lib/hyperframes/revisions'
import { DEFAULT_DRAFT } from '../lib/hyperframes/types'
import { revisionStatus } from '../components/hyperframes/RevisionHistory'

let sql: postgres.Sql
let owner: string
let visitor: string

beforeAll(async () => {
  sql = await freshDb('0011')
  owner = await makeUser(sql, 'layers-owner@example.test')
  visitor = await makeUser(sql, 'layers-visitor@example.test')
}, 120_000)
afterAll(async () => { await sql?.end() })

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
  await retryLayerRun(sql, owner, projectId, revisionId, null, randomUUID())
  const after = await getLayerScene(sql, owner, projectId, revisionId)
  expect(after.pending.find(item => item.id === unfinished.id)).toMatchObject({ status: 'pending' })
  expect(after.pending.find(item => item.id === newer.id)).toMatchObject({ status: 'failed', runId: newer.runId })
  expect((await getHyperframeProject(sql, owner, projectId)).activeRevisionId).toBe(revisionId)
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
