import { mergeComposition, parseComposition, type Composition, type CompositionChanges, type Layer } from '../../../../packages/hyperframes/src/layers'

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

export function changedLayerFields(before: Layer, after: Layer): string[] {
  const previous = new Map(Object.entries(before))
  const fields = new Set(Object.entries(after).flatMap(([field, value]) => previous.get(field) === value ? [] : [field]))
  // Keep the authored interval together when a generation also changes timing.
  if (fields.has('start') || fields.has('end')) {
    fields.add('start')
    fields.add('end')
  }
  return [...fields]
}

export function layerDelta(before: Composition, after: Composition): LayerDelta {
  const old = new Map(before.layers.map(layer => [layer.id, layer]))
  const next = new Map(after.layers.map(layer => [layer.id, layer]))
  const changes = [...new Set([...old.keys(), ...next.keys()])].flatMap<LayerDelta['changes'][number]>(id => {
    const prior = old.get(id)
    const value = next.get(id) ?? null
    if (prior && value && prior.kind === value.kind) {
      const fields = changedLayerFields(prior, value)
      return fields.length ? [{ id, value, fields }] : []
    }
    return [{ id, value }]
  })
  const order = [...next.keys()]
  return { changes, ...(!same(before.groups, after.groups) ? { groups: after.groups } : {}), ...(!same([...old.keys()], order) ? { order } : {}) }
}

export function hasLayerDelta(delta: LayerDelta): boolean {
  return !!(delta.changes.length || delta.groups || delta.order)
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
