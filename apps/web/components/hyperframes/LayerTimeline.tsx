'use client'

import type { Composition, Layer, LayerGroup, LayerKind, PendingLayer } from '../../../../packages/hyperframes/src/layers'
import styles from './layerEditor.module.css'

export const layerNames: Record<LayerKind, string> = {
  text: 'Teks', image: 'Gambar', shape: 'Bentuk', background: 'Latar', effect: 'Efek',
}

type Pending = PendingLayer & { runId: string }

export function LayerTimeline({ scene, pending, loading, frame, selected, expanded, onSeek, onSelect, onExpand, onRetry }: {
  scene: Composition; pending: Pending[]; loading: boolean; frame: number; selected: string | null; expanded: ReadonlySet<string>
  onSeek: (frame: number) => void; onSelect: (id: string) => void; onExpand: (id: string) => void; onRetry: (run: string) => void
}) {
  const total = scene.output.fps * scene.output.duration
  const pct = (value: number) => value / total * 100 + '%'
  const ready = new Map(scene.layers.map(layer => [layer.id, layer]))
  const stacked: Array<Layer | Pending> = [...scene.layers]
  for (const item of pending) {
    if (ready.has(item.id)) continue
    const before = new Set(item.before)
    const index = stacked.findIndex(layer => before.has(layer.id))
    stacked.splice(index < 0 ? stacked.length : index, 0, item)
  }
  const lines: Array<{ layer?: Layer; group?: LayerGroup; waiting?: Pending; nested?: boolean }> = []
  const handled = new Set<string>()
  const row = (item: Layer | Pending, nested = false) => 'runId' in item ? { waiting: item, nested } : { layer: item, nested }
  stacked.reverse()
  for (const entry of stacked) {
    const group = scene.groups.find(item => item.id === entry.groupId && item.presentation === 'grouped')
    if (!group) lines.push(row(entry))
    else if (!handled.has(group.id)) {
      handled.add(group.id)
      lines.push({ group })
      if (expanded.has(group.id)) {
        for (const item of stacked.filter(layer => layer.groupId === group.id)) lines.push(row(item, true))
      }
    }
  }
  return <section aria-label="Timeline lapisan" className={styles.timeline}>
    <div className={styles.ruler}>
      <label htmlFor="layer-playhead">Timeline</label>
      <div>
        <div className={styles.ticks} aria-hidden="true">{[0, 1, 2, 3, 4].map(mark => <span key={mark}>{Number((scene.output.duration * mark / 4).toFixed(1))} dtk</span>)}</div>
        <input id="layer-playhead" className={styles.seek} type="range" min={0} max={total - 1} step={1} value={frame}
          aria-valuetext={(frame / scene.output.fps).toFixed(2) + ' detik'} onChange={event => onSeek(Number(event.target.value))} />
      </div>
    </div>
    {!lines.length && (loading
      ? <div className={styles.shelfSkeleton} role="status" aria-label="Menyiapkan lapisan" />
      : <p className={styles.emptyRows}>Tambahkan lapisan atau buat pratinjau.</p>)}
    {lines.map(({ layer, group, waiting, nested }) => {
      const item = (layer ?? group ?? waiting)!
      const pendingUpdates = pending.filter(value => value.id === item.id || group && value.groupId === group.id)
      const failed = pendingUpdates.find(value => value.status === 'failed')
      const busy = pendingUpdates.some(value => value.status === 'pending')
      return <div className={styles.trackRow} key={item.id} data-layer-id={item.id} data-selected={selected === item.id} data-nested={nested || undefined}>
        <div className={styles.trackLabel}>
          {group && <button type="button" className={styles.disclosure} aria-label={expanded.has(item.id) ? 'Tutup ' + item.name : 'Buka ' + item.name}
            aria-expanded={expanded.has(item.id)} onClick={() => onExpand(item.id)}>{expanded.has(item.id) ? '−' : '+'}</button>}
          {waiting ? <span>{item.name}</span> : <button type="button" className={styles.trackSelect} aria-pressed={selected === item.id} onClick={() => onSelect(item.id)}>{item.name}</button>}
          {(waiting || group || pendingUpdates.length > 0) && <span className={styles.trackStatus} role={busy ? 'status' : undefined}>
            {busy ? 'Sedang dibuat' : failed ? <button type="button" onClick={() => onRetry(failed.runId)}>Coba lagi</button> : group ? 'Grup' : null}
          </span>}
        </div>
        <div className={styles.trackWell} aria-hidden="true">
          <div className={styles.playhead} style={{ left: pct(frame) }} />
          <div className={waiting ? waiting.status === 'failed' ? styles.failedBlock : styles.pendingBlock : styles.layerBlock}
            data-kind={layer?.kind ?? 'group'} style={{ left: pct(item.start), width: pct(item.end - item.start) }}>
            {layer?.hidden || group?.hidden ? 'Disembunyikan' : waiting ? '' : group ? item.name : layerNames[layer!.kind]}
          </div>
        </div>
      </div>
    })}
  </section>
}
