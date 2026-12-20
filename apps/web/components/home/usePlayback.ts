'use client'

import { useEffect, useState, type RefObject } from 'react'

export function usePlayback(surface: RefObject<HTMLElement | null>) {
  const [playing, setPlaying] = useState(true)
  const [inView, setInView] = useState(false)
  const [visible, setVisible] = useState(false)
  const [reducedMotion, setReducedMotion] = useState<boolean | null>(null)

  useEffect(() => {
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    const preference = () => {
      setReducedMotion(Boolean(media?.matches))
      setPlaying(!media?.matches)
    }
    const page = () => setVisible(!document.hidden)
    preference()
    page()
    media?.addEventListener('change', preference)
    document.addEventListener('visibilitychange', page)
    const observer = typeof IntersectionObserver === 'function'
      ? new IntersectionObserver(entries => setInView(Boolean(entries[entries.length - 1]?.isIntersecting)))
      : null
    if (observer && surface.current) observer.observe(surface.current)
    else setInView(true)
    return () => {
      observer?.disconnect()
      media?.removeEventListener('change', preference)
      document.removeEventListener('visibilitychange', page)
    }
  }, [surface])

  const onScreen = inView && visible
  return { playing, setPlaying, inView, onScreen, ready: reducedMotion !== null,
    reducedMotion: reducedMotion ?? true, active: playing && onScreen }
}
