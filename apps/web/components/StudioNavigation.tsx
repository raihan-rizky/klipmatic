'use client'

import { useEffect, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
import { History, KeyRound, Menu, Scissors, UserRound, X } from 'lucide-react'
import styles from './studioNavigation.module.css'

const links = [
  { href: '/#url-video', label: 'Klip AI', icon: Scissors },
  { href: '/editor', label: 'Buat dari prompt' },
  { href: '/#gaya', label: 'Pustaka gaya' },
  { href: '/#how-to-use', label: 'Cara kerja' },
  { href: '/projects', label: 'Riwayat', icon: History },
  { href: '/settings/keys', label: 'API Key', icon: KeyRound },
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
      {links.map(({ href, label, icon: Icon }) => {
        const current = href === '/#url-video' ? path === '/' : href === path
        return <a key={href} href={href} aria-current={current ? 'page' : undefined} onClick={() => setOpen(false)}>
          {Icon && <Icon aria-hidden="true" />}{label}
        </a>
      })}
      <a href="/login" className={styles.account} aria-label="Akun" onClick={() => setOpen(false)}>
        <UserRound aria-hidden="true" /><span>Akun</span>
      </a>
    </div>
  </nav>
}
