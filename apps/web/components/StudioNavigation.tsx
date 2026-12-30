'use client'

import { useEffect, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
import { Menu, X, UserRound } from 'lucide-react'
import styles from './studioNavigation.module.css'

const links = [
  { href: '/#cara-buat-video', label: 'Cara buat video', section: true },
  { href: '/#cara-kerja', label: 'Cara potong klip', section: true },
  { href: '/#gaya', label: 'Pustaka gaya', section: true },
  { href: '/#how-to-use', label: 'How To Use', section: true },
  { href: '/editor', label: 'Buat dari prompt' }, { href: '/#url-video', label: 'Cari klip' },
  { href: '/projects', label: 'Riwayat' }, { href: '/settings/keys', label: 'API Key' },
]

export function StudioNavigation() {
  const [open, setOpen] = useState(false)
  const nav = useRef<HTMLElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const path = usePathname()
  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => {
      if (!nav.current?.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setOpen(false); toggle.current?.focus() }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  return <nav aria-label="Navigasi utama" ref={nav} className={styles.nav}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false) }}>
    <button type="button" ref={toggle} className={styles.toggle} aria-expanded={open} aria-controls="studio-links"
      onClick={() => setOpen(!open)}>{open ? <X aria-hidden="true" /> : <Menu aria-hidden="true" />} Menu</button>
    <div className={styles.links} id="studio-links" data-open={open}>
      {links.map(link => <a key={link.href} href={link.href} data-section={link.section}
        aria-current={link.href === path ? 'page' : undefined}
        onClick={() => setOpen(false)}>{link.label}</a>)}
      <a href="/login" className={styles.account} aria-label="Akun" onClick={() => setOpen(false)}>
        <UserRound aria-hidden="true" /><span>Akun</span>
      </a>
    </div>
  </nav>
}
