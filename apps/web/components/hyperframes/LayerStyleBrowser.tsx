'use client'

import * as Dialog from '@radix-ui/react-dialog'
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { OutputSettings } from '../../../../packages/hyperframes/src/contracts'
import { createComposition, makeLayer, type LayerKind, type Presentation } from '../../../../packages/hyperframes/src/layers'
import { findLayerStyle, insertLayerStyle, LAYER_STYLES } from '../../../../packages/hyperframes/src/layer-styles'
import { insertLayerModule, LAYER_MODULES } from '../../../../packages/hyperframes/src/layer-modules'
import LayerCanvas from './LayerCanvas'
import { LayerStyleThumbnail } from './LayerStyleThumbnail'
import styles from './layerEditor.module.css'

const sampleImage = '81ad0770-c185-4bbd-8ea5-90a808a1423e'
const sampleImages = { [sampleImage]: '/presets/photos/mountain-morning.webp' }
const filters = { all: 'All', layers: 'Layers', layouts: 'Layouts', effects: 'Effects' } as const
const cards = [
  ...LAYER_MODULES.map(module => ({ ...module, filter: module.id === 'effect' ? 'effects' : module.type === 'layer' ? 'layers' : 'layouts',
    repository: '', grouped: module.type === 'layout' })),
  ...LAYER_STYLES.map(style => ({ ...style, filter: style.effect ? 'effects' : 'layouts', grouped: !style.effect })),
]
export interface StarterChoices { assetId?: string; targetId?: string }

export default function LayerStyleBrowser({ output, onClose, onChoose, onInsert, returnFocus, images = {}, targets = [], standalone = false }: {
  output: OutputSettings; onClose: () => void
  returnFocus: RefObject<HTMLButtonElement | null>
  images?: Record<string, string>; targets?: Array<{ id: string; name: string; kind: LayerKind | 'group' }>
  onChoose?: (id: string, presentation: Presentation) => void
  onInsert: (id: string, presentation: Presentation, options: StarterChoices) => void
  standalone?: boolean
}) {
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<keyof typeof filters>('all')
  const [selected, setSelected] = useState('background')
  const [assetId, setAssetId] = useState('')
  const [targetId, setTargetId] = useState('')
  const [presentation, setPresentation] = useState<Presentation>('separate')
  const [frame, setFrame] = useState(42)
  const [playing, setPlaying] = useState(false)
  const frameRef = useRef(frame)
  const hasPlayed = useRef(false)
  frameRef.current = frame
  const end = Math.min(output.fps * 4, output.duration * output.fps - 1)
  const card = cards.find(item => item.id === selected)!
  const style = findLayerStyle(selected)
  const targeted = !standalone && Boolean(style?.effect && style.effect !== 'grain')
  const choices = targets.filter(item => style?.effect !== 'rise' && style?.effect !== 'focus' || item.kind === 'text')
  const sample = useMemo(() => {
    const base = createComposition(output)
    if (style?.effect) base.layers.push(makeLayer('text', 'sample', 0, output.duration * output.fps))
    const inserted = style ? insertLayerStyle(base, selected, 'sample-style', 0, presentation, style.effect === 'grain' ? null : 'sample')
      : insertLayerModule(base, selected, 'sample-style', 0, presentation)
    return { ...inserted, layers: inserted.layers.map(layer => layer.kind === 'image' ? { ...layer, assetId: assetId && images[assetId] ? assetId : sampleImage } : layer) }
  }, [assetId, images, output, presentation, selected, style])
  const matches = cards.filter(item => (filter === 'all' || item.filter === filter) &&
    (item.name + ' ' + item.repository).toLowerCase().includes(search.trim().toLowerCase()))
  useEffect(() => {
    if (!playing) return
    const started = performance.now() - frameRef.current * 1000 / output.fps
    let id = 0
    const tick = (now: number) => {
      const next = Math.min(end, Math.floor((now - started) * output.fps / 1000))
      setFrame(next)
      if (next === end) setPlaying(false)
      else id = requestAnimationFrame(tick)
    }
    id = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(id)
  }, [end, output.fps, playing])
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className={styles.overlay} />
      <Dialog.Content className={styles.styleDialog} aria-describedby={undefined} onCloseAutoFocus={event => {
        event.preventDefault()
        returnFocus.current?.focus()
      }}>
        <header className={styles.panelTop}><Dialog.Title>Layer starters</Dialog.Title><Dialog.Close className={styles.button}>Close</Dialog.Close></header>
        <div className={styles.styleGrid}>
          <div>
            <label className={styles.label} htmlFor="layer-style-search">Search by style or repository</label>
            <input id="layer-style-search" className={styles.field} value={search} onChange={event => setSearch(event.target.value)} type="search" />
            <div className={styles.styleFilters} role="group" aria-label="Style type">
              {(Object.keys(filters) as Array<keyof typeof filters>).map(value => <button key={value} className={styles.button} type="button"
                aria-pressed={filter === value} onClick={() => setFilter(value)}>{filters[value]}</button>)}
            </div>
            <div className={styles.styleList} aria-label="Style choices">
              {matches.length ? matches.map(item => <button type="button" key={item.id} className={styles.styleRow}
                aria-pressed={item.id === selected} onClick={() => { setSelected(item.id); setAssetId(''); setTargetId(''); setPlaying(false); setFrame(42); hasPlayed.current = false }}>
                <LayerStyleThumbnail id={item.id} />
                <span className={styles.styleRowLabel}><strong>{item.name}</strong>{item.repository && <span>{item.repository}</span>}</span>
              </button>) : <p>No styles match your search.</p>}
            </div>
          </div>
          <section className={styles.styleDetails} aria-label={'Preview of ' + card.name}>
            <h3>{card.name}</h3>
            <div className={styles.styleSample}><LayerCanvas scene={sample} images={{ ...sampleImages, ...images }} frame={frame} /></div>
            <button type="button" className={styles.button} onClick={() => {
              if (!playing && (!hasPlayed.current || frame >= end)) setFrame(0)
              hasPlayed.current = true
              setPlaying(!playing)
            }}>{playing ? 'Pause preview' : 'Play preview'}</button>
            <p>{card.description}</p>
            {card.source && <div className={styles.actions}>
              <a href={card.source} className={styles.sourceLink} target="_blank" rel="noreferrer">{style ? style.repository + ' · ' + style.license : 'Design reference'}</a>
              {style && <a href="/hyperframes-style-notices.txt" className={styles.sourceLink} target="_blank" rel="noreferrer">License notices</a>}
            </div>}
            {style?.reference && <a href={style.reference} className={styles.sourceLink} target="_blank" rel="noreferrer">Shorts reference</a>}
            {selected === 'image' && Object.keys(images).length > 0 && <label className={styles.label}>Image
              <select className={styles.field} value={assetId} onChange={event => setAssetId(event.target.value)}>
                <option value="">Empty image slot</option>
                {Object.keys(images).map((id, index) => <option value={id} key={id}>Image {index + 1}</option>)}
              </select>
            </label>}
            {targeted && <label className={styles.label}>Effect target
              <select className={styles.field} value={targetId} onChange={event => setTargetId(event.target.value)}>
                <option value="">{choices.length ? 'Select a timeline target' : 'Add a target layer first'}</option>
                {choices.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
            </label>}
            {card.grouped && <label className={styles.label}>Timeline presentation
              <select className={styles.field} value={presentation} onChange={event => setPresentation(event.target.value as Presentation)}>
                <option value="separate">Separate layers</option>
                <option value="grouped">One group</option>
              </select>
            </label>}
          </section>
        </div>
        <footer className={styles.actions}>
          {style && onChoose && <button type="button" className={styles.button} onClick={() => { onChoose(selected, presentation); onClose() }}>Use as project style</button>}
          <button type="button" className={styles.primary} disabled={(targeted && !choices.some(item => item.id === targetId)) || (standalone && selected === 'image' && !images[assetId])}
            onClick={() => { onInsert(selected, presentation, { assetId: assetId || undefined, targetId: targetId || undefined }); onClose() }}>Add to timeline</button>
        </footer>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
