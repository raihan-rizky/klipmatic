'use client'

import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { ChevronLeft, ChevronRight, Pause, Play } from 'lucide-react'
import { STARTERS } from '@klipmatic/hyperframes/catalogue'
import { StarterFonts } from '../hyperframes/StyleSample'
import { StylePreviewCard } from './StylePreviewCard'
import { usePlayback } from './usePlayback'
import styles from './home.module.css'
import motion from './motion.module.css'

const count = STARTERS.length
const advanceDelay = 3600
const wrap = (index: number) => ((index % count) + count) % count

export function StyleReel() {
  const viewport = useRef<HTMLDivElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const offset = useRef(0)
  const drag = useRef<{ x: number; y: number; pitch: number } | null>(null)
  const swiped = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [position, setPosition] = useState(0)
  const [moving, setMoving] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [preview, setPreview] = useState<{ slot: number; playing: boolean } | null>(null)
  const [focused, setFocused] = useState(false)
  const { playing, setPlaying, active, onScreen, reducedMotion, ready } = usePlayback(viewport)
  const advancing = active && !hovered && !preview && !focused && !moving && count > 1
  const automaticSlot = playing && !moving && !reducedMotion ? position : null
  const selectedSlot = preview?.slot
  const previewSlot = selectedSlot ?? automaticSlot
  const running = onScreen && (preview?.playing ?? true)

  const expose = useCallback((next: number) => {
    offset.current = next
    setPosition(next)
    track.current?.style.setProperty('--position', String(next))
  }, [])
  const move = useCallback((step: number) => {
    setPreview(null)
    if (offset.current < 0 || offset.current >= count) {
      const strip = track.current
      if (strip) {
        strip.dataset.moving = 'false'
        expose(wrap(offset.current))
        strip.getBoundingClientRect()
        strip.dataset.moving = 'true'
      }
    }
    const next = Math.round(offset.current) + step
    setMoving(true)
    expose(next)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      setMoving(false)
      expose(wrap(next))
    }, 500)
  }, [expose])
  useEffect(() => { setPreview(null) }, [reducedMotion])
  useEffect(() => () => clearTimeout(timer.current), [])
  useEffect(() => {
    const view = viewport.current
    if (selectedSlot === undefined || !view) return
    const card = track.current?.querySelector<HTMLElement>('[data-reel-card="' + selectedSlot + '"]')
    if (!card) return
    const fit = () => {
      const bounds = view.getBoundingClientRect()
      const artwork = card.getBoundingClientRect()
      if (artwork.left < bounds.left - 1 || artwork.right > bounds.right + 1) expose(selectedSlot)
    }
    fit()
    if (typeof ResizeObserver !== 'function') return
    const observer = new ResizeObserver(fit)
    observer.observe(view)
    return () => observer.disconnect()
  }, [expose, selectedSlot])
  useEffect(() => {
    if (!advancing) return
    const timerId = setTimeout(() => move(1), advanceDelay)
    return () => clearTimeout(timerId)
  }, [advancing, position, move])

  function togglePreview(slot: number) {
    clearTimeout(timer.current)
    setMoving(false)
    setPlaying(false)
    const original = wrap(slot)
    if (moving || slot !== original) {
      expose(original)
      track.current?.querySelector<HTMLButtonElement>('[data-reel-card="' + original + '"] button')?.focus({ preventScroll: true })
    }
    setPreview({ slot: original, playing: slot !== previewSlot || !running })
  }

  return <section id="gaya" aria-labelledby="style-title" aria-roledescription="karosel"
    className={styles.stylesSection} tabIndex={-1} style={{ '--sample-period': advanceDelay + 'ms' } as CSSProperties}>
    <StarterFonts />
    <header className={styles.reelHeading}>
      <div><h2 id="style-title">Pustaka gaya<span>.</span></h2>
        <p>Tonton contoh gerak dari {count} gaya. Pilih <strong>Pakai gaya</strong> untuk membukanya di editor.</p>
      </div>
      <div className={styles.reelControls} role="group" aria-label="Kontrol pustaka gaya">
        <span className={styles.counter} aria-hidden="true">
          <span className={motion.reelWheel} data-running={advancing} style={{ animationDuration: advanceDelay + 'ms' }} />
          {String(wrap(Math.round(position)) + 1).padStart(2, '0')} <span>/ {count}</span>
        </span>
        <button className={styles.square} type="button" disabled={!ready} aria-label="Gaya sebelumnya" onClick={() => { setPlaying(false); move(-1) }}><ChevronLeft aria-hidden="true" /></button>
        <button className={styles.square} type="button" disabled={!ready} aria-label={playing ? 'Jeda pergeseran gaya' : 'Putar deretan gaya'}
          onClick={() => { setPreview(null); setPlaying(!playing) }}>{playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}</button>
        <button className={styles.square} type="button" disabled={!ready} aria-label="Gaya berikutnya" onClick={() => { setPlaying(false); move(1) }}><ChevronRight aria-hidden="true" /></button>
      </div>
    </header>
    <div ref={viewport} className={styles.reelWindow}
      onFocusCapture={event => {
        setFocused(true)
        const target = event.target as HTMLElement
        const card = target.closest<HTMLElement>('[data-reel-card]')
        if (!card || card.getAttribute('aria-hidden') === 'true' || !target.matches(':focus-visible')) return
        const slot = Number(card.dataset.reelCard)
        clearTimeout(timer.current)
        setMoving(false)
        setPreview(current => current?.slot === slot ? current : null)
        expose(slot)
      }}
      onBlurCapture={event => setFocused(event.currentTarget.contains(event.relatedTarget))}
      onKeyDown={event => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        event.preventDefault()
        const target = event.target as HTMLElement
        const card = target.closest<HTMLElement>('[data-reel-card]')
        const index = wrap(Number(card?.dataset.reelCard ?? 0) + (event.key === 'ArrowRight' ? 1 : -1))
        const control = target.closest('button') ? 'button' : 'a'
        track.current?.querySelector<HTMLElement>('[data-reel-card="' + index + '"] ' + control)?.focus({ preventScroll: true })
      }}
      onPointerEnter={event => { if (event.pointerType === 'mouse') setHovered(true) }}
      onPointerLeave={() => setHovered(false)}
      onPointerDown={event => {
        swiped.current = false
        if (!event.isPrimary || event.button !== 0) return
        const card = track.current?.firstElementChild
        if (!card) return
        const gap = parseFloat(getComputedStyle(track.current!).columnGap) || 0
        drag.current = { x: event.clientX, y: event.clientY, pitch: card.getBoundingClientRect().width + gap }
      }}
      onPointerMove={event => {
        const start = drag.current
        if (!start) return
        if (event.buttons === 0) { drag.current = null; return }
        const dx = event.clientX - start.x
        if (!swiped.current) {
          if (Math.abs(dx) < 9 || Math.abs(dx) < Math.abs(event.clientY - start.y)) return
          swiped.current = true
          event.currentTarget.setPointerCapture(event.pointerId)
          clearTimeout(timer.current)
          setMoving(false)
          setPlaying(false)
          setPreview(null)
        }
        const fraction = Math.max(-1, Math.min(1, dx / start.pitch))
        track.current?.style.setProperty('--position', String(offset.current - fraction))
      }}
      onPointerUp={event => {
        if (drag.current && swiped.current) {
          const dx = event.clientX - drag.current.x
          move(Math.abs(dx) > 32 ? -Math.sign(dx) : 0)
        }
        drag.current = null
      }}
      onPointerCancel={() => { if (swiped.current) move(0); drag.current = null }}
      onClickCapture={event => {
        if (swiped.current && event.detail !== 0) {
          event.preventDefault()
          event.stopPropagation()
          swiped.current = false
        }
      }}>
      <div ref={track} className={styles.reelTrack} data-moving={moving}>
        {Array.from({ length: count + 10 }, (_, i) => {
          const slot = i - 5
          return <StylePreviewCard key={slot} starter={STARTERS[wrap(slot)]!} slot={slot}
            duplicate={slot < 0 || slot >= count} ready={ready} onToggle={togglePreview}
            playback={slot === previewSlot ? (running ? 'playing' : 'paused') : undefined} />
        })}
      </div>
    </div>
  </section>
}
