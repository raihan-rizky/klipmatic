import type { Composition, Layer } from '../../../../packages/hyperframes/src/layers'
import { sceneTransitionKey } from '../../../../packages/hyperframes/src/scene-transitions'
import type { RecoveryRecord } from '@/lib/hyperframes/editorRecoveryStore'
import { applyLayerDelta, hasLayerDelta, isLayerDeltaApplied, layerDelta, type LayerDelta } from './layerEditorClient'

export interface LayerSaveAttempt { version: number; document: Composition; delta: LayerDelta }
export interface DraftContent { base: Composition; baseVersion: number; delta: LayerDelta; submitted?: LayerSaveAttempt }
export interface LayerDraftRecord extends RecoveryRecord, DraftContent { sequence: number }
export interface RecoveryConflict { key: string; label: string; current: unknown; proposed: unknown }

const equivalent = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export function rebaseLayerDraft(draft: DraftContent, remote: Composition, version: number, selected: ReadonlySet<string> = new Set()) {
  const local = applyLayerDelta(draft.base, draft.delta)
  const submitted = draft.submitted
  const base = submitted && version > submitted.version && isLayerDeltaApplied(remote, submitted.delta)
    ? submitted.document : draft.base
  const delta = layerDelta(base, local)
  const conflicts: RecoveryConflict[] = []
  const choose = (key: string, label: string, previous: unknown, current: unknown, proposed: unknown) => {
    if (equivalent(current, proposed)) return false
    if (equivalent(previous, current)) return true
    conflicts.push({ key, label, current, proposed })
    return selected.has(key)
  }
  const baseById = new Map(base.layers.map(layer => [layer.id, layer]))
  const remoteById = new Map(remote.layers.map(layer => [layer.id, layer]))
  const removedGroups = new Map<string, boolean>()
  const originalGroups = new Map(base.groups.map(group => [group.id, group]))
  const remoteGroups = new Map(remote.groups.map(group => [group.id, group]))
  for (const change of delta.groupChanges ?? []) {
    const group = originalGroups.get(change.id)
    if (change.value || !group) continue
    const actual = remoteGroups.get(group.id)
    if (!actual) { removedGroups.set(group.id, false); continue }
    const beforeMembers = base.layers.filter(layer => layer.groupId === group.id)
    const actualMembers = remote.layers.filter(layer => layer.groupId === group.id)
    const key = 'group:' + group.id
    const cutsOf = (scene: Composition) => scene.sceneTransitions?.filter(cut => cut.fromGroupId === group.id || cut.toGroupId === group.id) ?? []
    const concurrentChange = !equivalent(group, actual) || !equivalent(beforeMembers, actualMembers) ||
      !equivalent(cutsOf(base), cutsOf(remote))
    if (concurrentChange) {
      const changed = actualMembers.filter(layer => !equivalent(layer, baseById.get(layer.id))).map(layer => layer.name)
      conflicts.push({ key, label: group.name + ' · Remove group', current: changed.length ? changed : actual.name,
        proposed: 'Remove the group and its members' })
    }
    removedGroups.set(group.id, !concurrentChange || selected.has(key))
  }
  const changes: LayerDelta['changes'] = []
  for (const change of delta.changes) {
    const original = baseById.get(change.id) ?? null
    const actual = remoteById.get(change.id) ?? null
    // Removing the parent and its children is one structural choice.
    if (!change.value && original?.groupId && removedGroups.has(original.groupId)) continue
    const name = change.value?.name ?? original?.name ?? change.id
    if (!change.fields || !original || !actual || original.kind !== actual.kind || !change.value) {
      if (choose('layer:' + change.id, name, original, actual, change.value)) changes.push({ id: change.id, value: change.value })
      continue
    }
    const previous = new Map(Object.entries(original))
    const current = new Map(Object.entries(actual))
    const proposed = new Map(Object.entries(change.value))
    const fields = change.fields.filter(field => field !== 'start' && field !== 'end').filter(field =>
      choose(change.id + ':' + field, name + ' · ' + field, previous.get(field), current.get(field), proposed.get(field)))
    if (change.fields.includes('start') && choose(change.id + ':timing', name + ' · Timing',
      [original.start, original.end], [actual.start, actual.end], [change.value.start, change.value.end])) fields.push('start', 'end')
    if (fields.length) changes.push({ ...change, fields })
  }

  const groupChanges: NonNullable<LayerDelta['groupChanges']> = []
  for (const change of delta.groupChanges ?? []) {
    const { id, value } = change
    const before = originalGroups.get(id) ?? null
    const actual = remoteGroups.get(id) ?? null
    if (removedGroups.has(id) ? removedGroups.get(id) :
      choose('group:' + id, (value ?? before)!.name + ' · Group', before, actual, value)) {
      groupChanges.push(change)
      if (value) remoteGroups.set(id, value)
      else remoteGroups.delete(id)
    }
  }
  const cutChanges = (delta.transitionChanges ?? []).filter(change => {
    if (!remoteGroups.get(change.fromGroupId)?.scene || !remoteGroups.get(change.toGroupId)?.scene ||
        removedGroups.has(change.fromGroupId) || removedGroups.has(change.toGroupId)) return false
    const key = sceneTransitionKey(change)
    const matching = (scene: Composition) => scene.sceneTransitions?.find(cut => sceneTransitionKey(cut) === key) ?? null
    const from = remoteGroups.get(change.fromGroupId)!
    const to = remoteGroups.get(change.toGroupId)!
    return choose('transition:' + key, from.name + ' → ' + to.name, matching(base), matching(remote), change.value)
  })
  let order: string[] | undefined
  if (delta.order) {
    const common = new Set(delta.order.filter(id => baseById.has(id) && remoteById.has(id)))
    const keepCommon = (layers: readonly Layer[]) => layers.map(layer => layer.id).filter(id => common.has(id))
    const before = keepCommon(base.layers)
    const actual = keepCommon(remote.layers)
    const proposed = delta.order.filter(id => common.has(id))
    const hasNew = changes.some(change => change.value && !remoteById.has(change.id))
    if (equivalent(before, proposed) ? hasNew && equivalent(before, actual)
      : choose('order', 'Layer order', before, actual, proposed)) order = delta.order
    if (!order && hasNew && !equivalent(before, actual)) {
      order = [...actual, ...delta.order.filter(id => !common.has(id) && !remoteById.has(id))]
    }
  }
  let document = remote
  let valid = true
  try { document = applyLayerDelta(remote, { changes, groupChanges, transitionChanges: cutChanges, order }) }
  catch {
    valid = false
    conflicts.push({ key: 'composition', label: 'Composition structure', current: 'Saved timeline', proposed: 'Recovered timeline' })
  }
  return { document, fork: local, conflicts, valid, dirty: hasLayerDelta(layerDelta(remote, document)) }
}
