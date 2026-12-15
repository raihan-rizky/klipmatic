'use client'

import { ChevronDown, ChevronRight, Eye, EyeOff } from 'lucide-react'
import { useId, useLayoutEffect, useRef, type CSSProperties, type PointerEvent } from 'react'
import type { Composition, LayerKind } from '../../../../packages/hyperframes/src/layers'
import { clampTrim, timelineRows, trimLimits, type LayerTrim, type TrimEdge, type WaitingLayer } from './layerTimelineState'
import styles from './layerEditor.module.css'

export const layerNames: Record<LayerKind, string> = {
  text: 'Text', image: 'Image', shape: 'Shape', background: 'Background', effect: 'Effect',
}

type TimedItem = { id: string; name: string; start: number; end: number }
type Drag = { pointerId: number; handle: HTMLInputElement; item: TimedItem; edge: TrimEdge; x: number; width: number }

export function LayerTimeline({ scene, pending, loading, frame, selected, expanded, trim, onSeek, onSelect, onExpand, onVisibility, onTrimPreview, onTrim, onRetry }: {
  scene: Composition; pending: WaitingLayer[]; loading: boolean; frame: number; selected: string | null; expanded: ReadonlySet<string>; trim: LayerTrim | null
  onSeek: (frame: number) => void; onSelect: (id: string) => void; onExpand: (id: string) => void; onRetry: (run: string) => void
  onVisibility: (id: string) => void; onTrimPreview: (trim: LayerTrim | null) => void; onTrim: (trim: LayerTrim) => void
}) {
  const seekId = useId()
  const drag = useRef<Drag | null>(null)
  const total = scene.output.fps * scene.output.duration
  const pct = (value: number) => value / total * 100 + '%'
  const seconds = (value: number) => `${(value / scene.output.fps).toFixed(2)} seconds`
  const rows = timelineRows(scene, pending, expanded)

  function beginTrim(event: PointerEvent<HTMLInputElement>, item: TimedItem, edge: TrimEdge) {
    const width = event.currentTarget.parentElement?.getBoundingClientRect().width ?? 0
    if (event.button !== 0 || !width || drag.current) return
    event.preventDefault()
    event.currentTarget.focus({ preventScroll: true })
    event.currentTarget.setPointerCapture?.(event.pointerId)
    drag.current = { pointerId: event.pointerId, handle: event.currentTarget, item, edge, x: event.clientX, width }
  }

  function pointerTrim(event: PointerEvent<HTMLInputElement>, commit = false) {
    const active = drag.current
    if (!active || active.pointerId !== event.pointerId || active.handle !== event.currentTarget) return
    const { item, edge, x, width } = active
    const frame = clampTrim(item, edge, item[edge] + (event.clientX - x) / width * total, total)
    const next = frame === item[edge] ? null : { id: item.id, edge, frame }
    if (commit) drag.current = null
    if (commit && next) onTrim(next)
    else onTrimPreview(next)
  }

  function cancelTrim(pointerId?: number) {
    const active = drag.current
    if (!active || (pointerId !== undefined && active.pointerId !== pointerId)) return
    drag.current = null
    if (active.handle.isConnected && active.handle.hasPointerCapture?.(active.pointerId)) {
      active.handle.releasePointerCapture(active.pointerId)
    }
    onTrimPreview(null)
  }

  useLayoutEffect(() => {
    const active = drag.current
    if (!active) return
    const item = rows.find(row => row.item.id === active.item.id)?.item
    if (!active.handle.isConnected || item?.start !== active.item.start || item.end !== active.item.end) cancelTrim()
  })

  return <section aria-label="Layer timeline" className={styles.timeline}>
    <div className={styles.ruler}>
      <label htmlFor={seekId}>Playhead</label>
      <div className={styles.rulerWell}>
        <div className={styles.ticks} aria-hidden="true">{[0, 1, 2, 3, 4].map(mark => <span key={mark}>{Number((scene.output.duration * mark / 4).toFixed(1))}s</span>)}</div>
        <div className={styles.rulerMark} style={{ left: pct(frame) }} aria-hidden="true" />
        <input id={seekId} className={styles.seek} type="range" min={0} max={total - 1} step={1} value={frame}
          aria-valuetext={seconds(frame)} onChange={event => onSeek(Number(event.target.value))} />
      </div>
    </div>
    {!rows.length && (loading
      ? <div className={styles.shelfSkeleton} role="status" aria-label="Preparing layers" />
      : <p className={styles.emptyRows}>Add a layer or generate a composition to get started.</p>)}
    {rows.map(({ type, item, nested }) => {
      const pendingUpdates = pending.filter(value => value.id === item.id || type === 'group' && value.groupId === item.id)
      const failed = pendingUpdates.find(value => value.status === 'failed')
      const busy = pendingUpdates.some(value => value.status === 'pending')
      const parentHidden = 'groupId' in item && scene.groups.some(group => group.id === item.groupId && group.hidden)
      const hidden = ('hidden' in item && item.hidden) || parentHidden
      const active = selected === item.id
      const timing = trim?.id === item.id ? { ...item, [trim.edge]: trim.frame } : item
      const style = { '--clip-start': pct(timing.start), '--clip-end': pct(timing.end) } as CSSProperties
      const kind = 'kind' in item ? item.kind : 'group'
      const label = kind === 'group' ? 'Style group' : layerNames[kind]
      return <div className={styles.trackRow} key={item.id} data-layer-id={item.id} data-selected={active} data-hidden={hidden} data-nested={nested || undefined}>
        <div className={styles.trackLabel}>
          {type === 'group' && <button type="button" className={styles.disclosure} aria-label={`${expanded.has(item.id) ? 'Collapse' : 'Expand'} ${item.name}`}
            aria-expanded={expanded.has(item.id)} onClick={() => onExpand(item.id)}>{expanded.has(item.id) ? <ChevronDown aria-hidden size={15} /> : <ChevronRight aria-hidden size={15} />}</button>}
          <div className={styles.trackIdentity}>
            <button type="button" className={styles.trackSelect} data-select-layer aria-pressed={active} onClick={() => onSelect(item.id)}>
              <strong>{item.name}</strong><span>{busy ? `${label} · Generating` : failed ? `${label} · Failed` : label}</span>
            </button>
          </div>
          {type !== 'pending' && <button type="button" className={styles.visibility} aria-label={`${item.hidden ? 'Show' : 'Hide'} ${item.name}`}
            title={parentHidden ? 'Parent group is hidden' : `${item.hidden ? 'Show' : 'Hide'} layer`} onClick={() => onVisibility(item.id)}>
            {hidden ? <EyeOff aria-hidden size={16} /> : <Eye aria-hidden size={16} />}
          </button>}
          {failed && <button type="button" className={styles.trackRetry} aria-label={`Retry ${item.name}`} onClick={() => onRetry(failed.runId)}>Retry</button>}
        </div>
        <div className={styles.trackWell} style={style}>
          <button type="button" className={styles.trackHit} aria-label={`Select ${item.name} on timeline`} aria-pressed={active} onClick={() => onSelect(item.id)}>
            <span className={type === 'pending' ? item.status === 'failed' ? styles.failedBlock : styles.pendingBlock : styles.layerBlock}
              data-kind={kind} aria-hidden="true">
              <span>{hidden ? 'Hidden' : type === 'pending' ? item.status === 'failed' ? 'Failed' : 'Generating' : 'text' in item ? item.text : label}</span>
            </span>
          </button>
          <div className={styles.playhead} style={{ left: pct(frame) }} aria-hidden="true" />
          {active && type !== 'pending' && (['start', 'end'] as const).map(edge => {
            const limits = trimLimits(timing, edge, total)
            return <input key={edge} className={styles.trimHandle} type="range" data-edge={edge} min={limits.min} max={limits.max} step={1}
              value={timing[edge]} aria-label={`Trim ${edge} of ${item.name}`} aria-valuetext={seconds(timing[edge])}
              title={`Drag to trim the ${edge}, or use the arrow keys`}
              onPointerDown={event => beginTrim(event, item, edge)} onPointerMove={event => pointerTrim(event)} onPointerUp={event => pointerTrim(event, true)}
              onPointerCancel={event => cancelTrim(event.pointerId)} onLostPointerCapture={event => cancelTrim(event.pointerId)}
              onKeyDown={event => { if (event.key === 'Escape' && drag.current) { event.preventDefault(); cancelTrim() } }}
              onChange={event => { if (!drag.current) onTrim({ id: item.id, edge, frame: Number(event.target.value) }) }} />
          })}
        </div>
      </div>
    })}
  </section>
}
