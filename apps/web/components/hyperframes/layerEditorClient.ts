import { changedLayerFields, mergeComposition, parseComposition, type Composition, type CompositionChanges } from '../../../../packages/hyperframes/src/layers'
import { sceneTransitionKey, type SceneTransitionChange } from '../../../../packages/hyperframes/src/scene-transitions'

export { changedLayerFields }

export class LayerRequestError extends Error {
  constructor(message: string, readonly code = 'NETWORK_ERROR', readonly status = 0) { super(message) }
}

export async function layerRequest<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(path, { method, cache: 'no-store', headers: body === undefined ? undefined : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const result = await response.json().catch(() => null)
  if (!response.ok) throw new LayerRequestError(result?.error?.message ?? 'The request failed. Try again.', result?.error?.code, response.status)
  return result as T
}

export async function layerCommand<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const storageKey = 'klipmatic:layer-command:' + path
  const signature = JSON.stringify(body)
  let remembered: { signature?: string; requestKey?: string } | null = null
  try { remembered = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null') } catch {}
  const requestKey = (remembered?.signature === signature && remembered.requestKey) || crypto.randomUUID()
  sessionStorage.setItem(storageKey, JSON.stringify({ signature, requestKey }))
  try {
    const result = await layerRequest<T>(path, 'POST', { ...body, requestKey })
    sessionStorage.removeItem(storageKey)
    return result
  } catch (cause) {
    if (cause instanceof LayerRequestError && cause.status >= 400 && cause.status < 500 && ![408, 429].includes(cause.status)) {
      sessionStorage.removeItem(storageKey)
    }
    throw cause
  }
}

export type LayerDelta = CompositionChanges

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right)

export function layerDelta(before: Composition, after: Composition): LayerDelta {
  const old = new Map(before.layers.map(layer => [layer.id, layer]))
  const next = new Map(after.layers.map(layer => [layer.id, layer]))
  const changes = [...new Set([...old.keys(), ...next.keys()])].flatMap<LayerDelta['changes'][number]>(id => {
    const prior = old.get(id)
    const value = next.get(id) ?? null
    if (prior && value && prior.kind === value.kind) {
      const fields = changedLayerFields(prior, value)
      const edited = value.kind === 'text' ? { ...value,
        ...(fields.includes('textFit') && { textFit: value.textFit ?? null }),
        ...(fields.includes('subtitleAnimation') && { subtitleAnimation: value.subtitleAnimation ?? null }),
      } : value
      return fields.length ? [{ id, value: edited, fields }] : []
    }
    return [{ id, value }]
  })
  const order = [...next.keys()]
  const oldGroups = new Map(before.groups.map(group => [group.id, group]))
  const newGroups = new Map(after.groups.map(group => [group.id, group]))
  const groupChanges = [...new Set([...oldGroups.keys(), ...newGroups.keys()])].flatMap(id => {
    const value = newGroups.get(id) ?? null
    return same(oldGroups.get(id) ?? null, value) ? [] : [{ id, value }]
  })
  const oldCuts = new Map(before.sceneTransitions?.map(cut => [sceneTransitionKey(cut), cut]))
  const newCuts = new Map(after.sceneTransitions?.map(cut => [sceneTransitionKey(cut), cut]))
  const transitionChanges = [...new Set([...oldCuts.keys(), ...newCuts.keys()])].flatMap<SceneTransitionChange>(key => {
    const prior = oldCuts.get(key), value = newCuts.get(key) ?? null
    const pair = value ?? prior!
    return same(prior ?? null, value) ? [] : [{ fromGroupId: pair.fromGroupId, toGroupId: pair.toGroupId, value }]
  })
  return { changes, ...(groupChanges.length ? { groupChanges } : {}),
    ...(!same([...old.keys()], order) ? { order } : {}), ...(transitionChanges.length ? { transitionChanges } : {}) }
}

export function hasLayerDelta(delta: LayerDelta): boolean {
  return !!(delta.changes.length || delta.groups || delta.groupChanges?.length || delta.order || delta.transitionChanges?.length)
}

export function applyLayerDelta(scene: Composition, delta: LayerDelta): Composition {
  return parseComposition(mergeComposition(scene, delta))
}

export function isLayerDeltaApplied(scene: Composition, delta: LayerDelta): boolean {
  const byId = new Map(scene.layers.map(layer => [layer.id, layer]))
  if (delta.changes.some(({ id, value }) => value && byId.get(id)?.kind !== value.kind)) return false
  try { return !hasLayerDelta(layerDelta(scene, applyLayerDelta(scene, delta))) }
  catch { return false }
}
