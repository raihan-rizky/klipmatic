'use client'

import * as Dialog from '@radix-ui/react-dialog'
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { OutputSettings } from '../../../../packages/hyperframes/src/contracts'
import { createComposition, makeLayer, type Presentation } from '../../../../packages/hyperframes/src/layers'
import { findLayerStyle, insertLayerStyle, LAYER_STYLES } from '../../../../packages/hyperframes/src/layer-styles'
import LayerCanvas from './LayerCanvas'
import styles from './layerEditor.module.css'

const sampleImage = '81ad0770-c185-4bbd-8ea5-90a808a1423e'
const sampleImages = { [sampleImage]: '/presets/photos/mountain-morning.webp' }
const filters = { all: 'All', layouts: 'Layouts', effects: 'Effects' } as const

export default function LayerStyleBrowser({ output, onClose, onChoose, onInsert, returnFocus }: {
  output: OutputSettings; onClose: () => void
  returnFocus: RefObject<HTMLButtonElement | null>
  onChoose: (id: string, presentation: Presentation) => void; onInsert: (id: string, presentation: Presentation) => void
}) {
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<keyof typeof filters>('all')
  const [selected, setSelected] = useState('caption-news')
  const [presentation, setPresentation] = useState<Presentation>('separate')
  const [frame, setFrame] = useState(42)
  const [playing, setPlaying] = useState(false)
  const frameRef = useRef(frame)
  const hasPlayed = useRef(false)
  frameRef.current = frame
  const end = Math.min(output.fps * 4, output.duration * output.fps - 1)
  const style = findLayerStyle(selected)!
  const sample = useMemo(() => {
    const base = createComposition(output)
    if (style.effect) base.layers.push(makeLayer('text', 'sample', 0, output.duration * output.fps))
    const inserted = insertLayerStyle(base, selected, 'sample-style', 0, presentation, style.effect === 'grain' ? null : 'sample')
    return { ...inserted, layers: inserted.layers.map(layer => layer.kind === 'image' ? { ...layer, assetId: sampleImage } : layer) }
  }, [output, presentation, selected, style.effect])
  const matches = LAYER_STYLES.filter(item => (filter === 'all' || (filter === 'effects' ? !!item.effect : !item.effect)) &&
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
        <header className={styles.panelTop}><Dialog.Title>Layer styles</Dialog.Title><Dialog.Close className={styles.button}>Close</Dialog.Close></header>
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
                aria-pressed={item.id === selected} onClick={() => { setSelected(item.id); setPlaying(false); setFrame(42); hasPlayed.current = false }}>
                <strong>{item.name}</strong><span>{item.repository}</span>
              </button>) : <p>No styles match your search.</p>}
            </div>
          </div>
          <section className={styles.styleDetails} aria-label={'Preview of ' + style.name}>
            <h3>{style.name}</h3>
            <div className={styles.styleSample}><LayerCanvas scene={sample} images={sampleImages} frame={frame} /></div>
            <button type="button" className={styles.button} onClick={() => {
              if (!playing && (!hasPlayed.current || frame >= end)) setFrame(0)
              hasPlayed.current = true
              setPlaying(!playing)
            }}>{playing ? 'Pause preview' : 'Play preview'}</button>
            <p>{style.description}</p>
            <div className={styles.actions}>
              <a href={style.source} className={styles.sourceLink} target="_blank" rel="noreferrer">{style.repository} · {style.license}</a>
              <a href="/hyperframes-style-notices.txt" className={styles.sourceLink} target="_blank" rel="noreferrer">License notices</a>
            </div>
            {!style.effect && <label className={styles.label}>Timeline presentation
              <select className={styles.field} value={presentation} onChange={event => setPresentation(event.target.value as Presentation)}>
                <option value="separate">Separate layers</option>
                <option value="grouped">One group</option>
              </select>
            </label>}
          </section>
        </div>
        <footer className={styles.actions}>
          <button type="button" className={styles.button} onClick={() => { onChoose(selected, presentation); onClose() }}>Use for next generation</button>
          <button type="button" className={styles.primary} onClick={() => { onInsert(selected, presentation); onClose() }}>Add to timeline</button>
        </footer>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
