'use client'

import { useEffect, useRef, useState, type RefObject } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { STARTERS, getStarter } from '@klipmatic/hyperframes/catalogue'
import { MOTION_STYLES } from '../../../../packages/hyperframes/src/motion-styles'
import { findLunaProfile, matchesLunaProfile } from '../../../../packages/hyperframes/src/luna-profiles'
import { StyleProfileList } from './StyleProfileList'
import { MotionStyleSample } from './MotionStyleSample'
import { Palette, StarterFonts, StyleSample } from './StyleSample'
import { StyleThumbnail } from './StyleThumbnail'
import styles from './hyperframes.module.css'

export const EDITABLE_STARTERS = 'editable-starters'

export function StyleGallery({ open, value, onApply, onClose, returnFocus, allowEditableStarters = false }: {
  open: boolean; value: string | null; onApply: (value: string | null) => void; onClose: () => void; returnFocus?: RefObject<HTMLButtonElement | null>
  allowEditableStarters?: boolean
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
  const editable = choice === EDITABLE_STARTERS
  const profile = findLunaProfile(choice)
  const selected = editable || profile ? null : getStarter(choice)
  const name = editable ? 'Editable starters' : profile?.name ?? selected?.name ?? 'Auto dari prompt'
  const search = query.trim().toLocaleLowerCase()
  const featured = MOTION_STYLES.filter(style => matchesLunaProfile(findLunaProfile(style.id)!, search))
  const matches = STARTERS.filter(starter => (category === 'Semua' || starter.category === category) && [starter.name, starter.description, ...starter.fonts].join(' ').toLocaleLowerCase().includes(search))
  return <Dialog.Root open={open} onOpenChange={next => { if (!next) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className={styles.backdrop} />
      <Dialog.Content className={`${styles.scope} ${styles.gallery}`} onCloseAutoFocus={event => { if (returnFocus?.current) { event.preventDefault(); returnFocus.current.focus() } }}>
        <StarterFonts />
        <header className={styles.galleryHeader}>
          <div><Dialog.Title>{allowEditableStarters ? 'Styles' : 'Galeri gaya'}</Dialog.Title><Dialog.Description>{allowEditableStarters
            ? 'Pilih cara Luna menampilkan aksi dari brief.'
            : 'Mulai dari palet, tipografi, dan komposisi. Gerakannya dibuat dari prompt kamu.'}</Dialog.Description></div>
          <Dialog.Close className={styles.secondary} aria-label={allowEditableStarters ? 'Close style gallery' : 'Tutup galeri gaya'}>
            {allowEditableStarters ? 'Close' : 'Tutup'}
          </Dialog.Close>
        </header>
        <div className={styles.galleryBody}>
          <div className={styles.galleryBrowser}>
            {allowEditableStarters && <div className={styles.composerOptions}>
              <button type="button" className={styles.secondary} aria-pressed={choice === null} onClick={() => setChoice(null)}>Auto</button>
              <button type="button" className={styles.secondary} aria-pressed={editable}
                onClick={() => setChoice(EDITABLE_STARTERS)}>Editable starters</button>
            </div>}
            <label htmlFor="starter-search">Cari gaya</label>
            <input id="starter-search" type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Nama, kategori, atau font" />
            {featured.length > 0 && <div className={styles.galleryGrid} role="group" aria-label="Contoh gaya pilihan">
              {featured.map(style => <button key={style.id} type="button" className={styles.starterCard} aria-label={`Pilih ${style.name}`}
                aria-pressed={choice === style.id} onClick={() => choose(style.id)}>
                <StyleThumbnail id={style.id} />
                <span className={styles.starterName}>{style.name}{choice === style.id && <span aria-hidden="true">✓</span>}</span>
              </button>)}
            </div>}
            {open && <StyleProfileList query={search} value={choice} onChoose={choose} hasOtherMatches={matches.length > 0 || featured.length > 0} />}
            <div className={styles.filters} role="group" aria-label="Kategori gaya">
              {['Semua', 'Editorial', 'Bold', 'Minimal', 'Playful'].map(item => <button key={item} type="button" aria-pressed={category === item} onClick={() => setCategory(item)}>{item}</button>)}
            </div>
            <p className={styles.muted} role="status">{matches.length} dari {STARTERS.length} gaya</p>
            <div className={styles.galleryGrid}>
              {matches.map(starter => <button key={starter.id} type="button" className={styles.starterCard} aria-label={`Pilih ${starter.name}`} aria-pressed={choice === starter.id} onClick={() => choose(starter.id)}>
                <StyleSample starter={starter} ratio={1.45} /><span className={styles.starterName}>{starter.name}{choice === starter.id && <span aria-hidden="true">✓</span>}</span><span className={styles.starterDescription}>{starter.description}</span>
              </button>)}
            </div>
            {query && <button type="button" className={styles.secondary} onClick={() => { setQuery(''); setCategory('Semua') }}>Hapus pencarian</button>}
          </div>
          <aside ref={detail} className={styles.galleryDetail} aria-label="Detail gaya yang dipilih">
            <h3>{name}</h3>
            {!profile && <p>{editable ? 'Luna builds the timeline from editable starter layouts.' : selected?.description ?? 'Palet dan tipografi mengikuti ide videomu.'}</p>}
            {profile ? <MotionStyleSample profile={profile} /> : <StyleSample starter={selected} />}
            {selected && <><Palette colors={selected.palette} /><p className={styles.fontDetail}>{selected.fonts.join(' · ')}</p><a className={styles.textLink} href={selected.source} target="_blank" rel="noreferrer">Lihat sumber FRAME</a></>}
            {!allowEditableStarters && <button type="button" className={styles.secondary} aria-pressed={choice === null} onClick={() => setChoice(null)}>Auto dari prompt</button>}
          </aside>
        </div>
        <footer className={styles.galleryFooter}>
          {!allowEditableStarters && <p>Contoh gaya, bukan video jadi.</p>}
          <button type="button" className={styles.primary} onClick={() => { onApply(choice); onClose() }}>
            {allowEditableStarters ? 'Apply ' + (choice === null ? 'Auto' : name) : 'Gunakan ' + name}
          </button>
        </footer>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
