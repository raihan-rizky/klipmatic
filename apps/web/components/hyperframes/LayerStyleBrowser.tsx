'use client'

import * as Dialog from '@radix-ui/react-dialog'
import { useEffect, useMemo, useState, type RefObject } from 'react'
import type { OutputSettings } from '../../../../packages/hyperframes/src/contracts'
import { createComposition, makeLayer, type Presentation } from '../../../../packages/hyperframes/src/layers'
import { findLayerStyle, insertLayerStyle, LAYER_STYLES } from '../../../../packages/hyperframes/src/layer-styles'
import LayerCanvas from './LayerCanvas'
import styles from './layerEditor.module.css'

const sampleImages: Record<string, string> = {}

export default function LayerStyleBrowser({ output, onClose, onChoose, onInsert, returnFocus }: {
  output: OutputSettings; onClose: () => void
  returnFocus: RefObject<HTMLButtonElement | null>
  onChoose: (id: string, presentation: Presentation) => void; onInsert: (id: string, presentation: Presentation) => void
}) {
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState('caption-news')
  const [presentation, setPresentation] = useState<Presentation>('separate')
  const [frame, setFrame] = useState(24)
  const [playing, setPlaying] = useState(false)
  const style = findLayerStyle(selected)!
  const sample = useMemo(() => {
    const base = createComposition(output)
    if (style.effect) base.layers.push(makeLayer('text', 'sample', 0, output.duration * output.fps))
    return insertLayerStyle(base, selected, 'sample-style', 0, presentation, style.effect === 'grain' ? null : 'sample')
  }, [output, presentation, selected, style.effect])
  const matches = LAYER_STYLES.filter(item => (item.name + ' ' + item.repository).toLowerCase().includes(search.trim().toLowerCase()))
  useEffect(() => {
    if (!playing) return
    const started = performance.now()
    let id = 0
    const tick = (now: number) => {
      const next = Math.min(58, Math.floor((now - started) * output.fps / 1000))
      setFrame(next)
      if (next === 58) setPlaying(false)
      else id = requestAnimationFrame(tick)
    }
    id = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(id)
  }, [output.fps, playing])
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className={styles.overlay} />
      <Dialog.Content className={styles.styleDialog} aria-describedby={undefined} onCloseAutoFocus={event => {
        event.preventDefault()
        returnFocus.current?.focus()
      }}>
        <header className={styles.panelTop}><Dialog.Title>Gaya lapisan</Dialog.Title><Dialog.Close className={styles.button}>Tutup</Dialog.Close></header>
        <div className={styles.styleGrid}>
          <div>
            <label htmlFor="layer-style-search">Cari gaya atau sumber</label>
            <input id="layer-style-search" className={styles.field} value={search} onChange={event => setSearch(event.target.value)} type="search" />
            <div className={styles.styleList} aria-label="Pilihan gaya">
              {matches.length ? matches.map(item => <button type="button" key={item.id} className={styles.styleRow}
                aria-pressed={item.id === selected} onClick={() => { setSelected(item.id); setPlaying(false); setFrame(24) }}>
                <strong>{item.name}</strong><span>{item.repository}</span>
              </button>) : <p>Gaya tidak ditemukan.</p>}
            </div>
          </div>
          <section aria-label={'Contoh ' + style.name}>
            <div className={styles.styleSample}><LayerCanvas scene={sample} images={sampleImages} frame={frame} /></div>
            <button type="button" className={styles.button} onClick={() => setPlaying(value => !value)}>{playing ? 'Jeda contoh' : 'Putar contoh'}</button>
            <p>{style.description}</p>
            <div className={styles.actions}>
              <a href={style.source} className={styles.sourceLink} target="_blank" rel="noreferrer">{style.repository} · {style.license}</a>
              <a href="/hyperframes-style-notices.txt" className={styles.sourceLink} target="_blank" rel="noreferrer">Pemberitahuan lisensi</a>
            </div>
            {!style.effect && <label className={styles.label}>Tampilan timeline
              <select className={styles.field} value={presentation} onChange={event => setPresentation(event.target.value as Presentation)}>
                <option value="separate">Lapisan terpisah</option>
                <option value="grouped">Komposisi utuh</option>
              </select>
            </label>}
          </section>
        </div>
        <footer className={styles.actions}>
          <button type="button" className={styles.button} onClick={() => { onChoose(selected, presentation); onClose() }}>Pilih untuk pratinjau</button>
          <button type="button" className={styles.primary} onClick={() => { onInsert(selected, presentation); onClose() }}>Tambah ke timeline</button>
        </footer>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
