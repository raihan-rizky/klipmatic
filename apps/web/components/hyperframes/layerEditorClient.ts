import { mergeLayerOrder, parseComposition, type Composition, type LayerGroup } from '../../../../packages/hyperframes/src/layers'
import type { LayerChanges } from '@/lib/hyperframes/layers'

export class LayerRequestError extends Error {
  constructor(message: string, readonly code = 'NETWORK_ERROR') { super(message) }
}

export async function layerRequest<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(path, { method, cache: 'no-store', headers: body === undefined ? undefined : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const result = await response.json().catch(() => null)
  if (!response.ok) throw new LayerRequestError(result?.error?.message ?? 'Permintaan belum selesai. Coba lagi.', result?.error?.code)
  return result as T
}

export interface LayerDelta {
  changes: LayerChanges
  groups?: LayerGroup[]
  order?: string[]
}

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right)

export function layerDelta(before: Composition, after: Composition): LayerDelta {
  const old = new Map(before.layers.map(layer => [layer.id, layer]))
  const next = new Map(after.layers.map(layer => [layer.id, layer]))
  const changes = [...new Set([...old.keys(), ...next.keys()])].flatMap(id =>
    same(old.get(id), next.get(id)) ? [] : [{ id, value: next.get(id) ?? null }],
  )
  const order = [...next.keys()]
  return { changes, ...(!same(before.groups, after.groups) ? { groups: after.groups } : {}), ...(!same([...old.keys()], order) ? { order } : {}) }
}

export function hasLayerDelta(delta: LayerDelta): boolean {
  return !!(delta.changes.length || delta.groups || delta.order)
}

export function applyLayerDelta(scene: Composition, delta: LayerDelta): Composition {
  const map = new Map(scene.layers.map(layer => [layer.id, layer]))
  for (const { id, value } of delta.changes) {
    if (value) map.set(id, value)
    else map.delete(id)
  }
  return parseComposition({ ...scene, groups: delta.groups ?? scene.groups, layers: mergeLayerOrder(map.values(), delta.order ?? []) })
}
