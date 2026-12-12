'use client'

import { useEffect, useRef, useState, type RefObject } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { STARTERS, getStarter } from '@klipmatic/hyperframes/catalogue'
import { Palette, StarterFonts, StyleSample } from './StyleSample'
import styles from './hyperframes.module.css'

export function StyleGallery({ open, value, onApply, onClose, returnFocus }: {
  open: boolean; value: string | null; onApply: (value: string | null) => void; onClose: () => void; returnFocus?: RefObject<HTMLButtonElement | null>
}) {
  const [choice, setChoice] = useState(value)
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('Semua')
  const detail = useRef<HTMLElement>(null)
  const choose = (id: string) => {
    setChoice(id)
    if (window.innerWidth <= 760) requestAnimationFrame(() => detail.current?.scrollIntoView({ block: 'start', behavior: 'instant' }))
  }
  useEffect(() => { if (open) { setChoice(value); setQuery(''); setCategory('Semua') } }, [open, value])
  const selected = getStarter(choice)
  const matches = STARTERS.filter(starter => (category === 'Semua' || starter.category === category) && [starter.name, starter.description, ...starter.fonts].join(' ').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  return <Dialog.Root open={open} onOpenChange={next => { if (!next) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className={styles.backdrop} />
      <Dialog.Content className={`${styles.scope} ${styles.gallery}`} onCloseAutoFocus={event => { if (returnFocus?.current) { event.preventDefault(); returnFocus.current.focus() } }}>
        <StarterFonts />
        <header className={styles.galleryHeader}>
          <div><Dialog.Title>Style starters</Dialog.Title><Dialog.Description>Mulai dari palet, tipografi, dan komposisi. Gerakannya dibuat dari prompt kamu.</Dialog.Description></div>
          <Dialog.Close className={styles.secondary} aria-label="Tutup galeri gaya">Tutup</Dialog.Close>
        </header>
        <div className={styles.galleryBody}>
          <div className={styles.galleryBrowser}>
            <label htmlFor="starter-search">Cari gaya</label>
            <input id="starter-search" type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Nama, karakter, atau font" />
            <div className={styles.filters} role="group" aria-label="Kategori gaya">
              {['Semua', 'Editorial', 'Bold', 'Minimal', 'Playful'].map(item => <button key={item} type="button" aria-pressed={category === item} onClick={() => setCategory(item)}>{item}</button>)}
            </div>
            <p className={styles.muted} role="status">{matches.length} dari {STARTERS.length} gaya</p>
            <div className={styles.galleryGrid}>
              {matches.map(starter => <button key={starter.id} type="button" className={styles.starterCard} aria-label={`Pilih ${starter.name}`} aria-pressed={choice === starter.id} onClick={() => choose(starter.id)}>
                <StyleSample starter={starter} ratio={1.45} /><span className={styles.starterName}>{starter.name}{choice === starter.id && <span aria-hidden="true">✓</span>}</span><span className={styles.starterDescription}>{starter.description}</span>
              </button>)}
            </div>
            {matches.length === 0 && <div className={styles.empty}><strong>Gaya tidak ditemukan</strong><p>Coba nama atau kategori lain.</p><button type="button" className={styles.secondary} onClick={() => { setQuery(''); setCategory('Semua') }}>Hapus pencarian</button></div>}
          </div>
          <aside ref={detail} className={styles.galleryDetail} aria-label="Detail gaya yang dipilih">
            <StyleSample starter={selected} />
            <h3>{selected?.name ?? 'Auto dari prompt'}</h3>
            <p>{selected?.description ?? 'Palet dan tipografi mengikuti ide videomu.'}</p>
            {selected && <><Palette colors={selected.palette} /><p className={styles.fontDetail}>{selected.fonts.join(' · ')}</p><a className={styles.textLink} href={selected.source} target="_blank" rel="noreferrer">Lihat sumber FRAME</a></>}
            <button type="button" className={styles.secondary} aria-pressed={choice === null} onClick={() => setChoice(null)}>Auto dari prompt</button>
          </aside>
        </div>
        <footer className={styles.galleryFooter}><p>Contoh gaya, bukan video jadi.</p><button type="button" className={styles.primary} onClick={() => { onApply(choice); onClose() }}>Gunakan {selected?.name ?? 'Auto dari prompt'}</button></footer>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
