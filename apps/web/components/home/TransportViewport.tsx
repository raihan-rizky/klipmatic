'use client'

import { useEffect, useRef, useState, type RefObject } from 'react'
import brandMark from '@/app/icon.svg'
import { FOOTAGE, type TransportFrame } from './transport/state'
import styles from './home.module.css'

export type FrameRenderer = ((frame: TransportFrame) => void) | null

async function readHubMark() {
  const mark = new Image()
  mark.src = brandMark.src
  return mark.decode().then(() => mark, () => null)
}

export function TransportViewport({ currentFrame, renderer, sourceError, setSourceError }: {
  currentFrame: RefObject<TransportFrame>
  renderer: RefObject<FrameRenderer>
  sourceError: boolean
  setSourceError: (failed: boolean) => void
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const poster = useRef<HTMLImageElement>(null)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    const screen = canvas.current
    const image = poster.current
    if (!screen || !image) return
    if (image.complete) setSourceError(image.naturalWidth === 0)
    let live = true
    let generation = 0
    let world: ReturnType<typeof import('./transport/world').createTransport> = null
    const resize = () => {
      if (!world) return
      const dpr = Math.min(window.devicePixelRatio || 1, 1.6)
      screen.width = Math.max(1, Math.round(screen.clientWidth * dpr))
      screen.height = Math.max(1, Math.round(screen.clientHeight * dpr))
      world.render(currentFrame.current)
    }
    const sizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null
    const open = async () => {
      const attempt = ++generation
      try {
        const [module, mark] = await Promise.all([import('./transport/world'), readHubMark(), image.decode()])
        if (!live || attempt !== generation) return
        world = module.createTransport(screen, image, mark)
        if (!world) return
        renderer.current = world.render
        resize()
        setReady(true)
      } catch {
        if (live && attempt === generation) setReady(false)
      }
    }
    const lost = (event: Event) => {
      event.preventDefault()
      generation++
      renderer.current = null
      world?.dispose()
      world = null
      setReady(false)
    }
    screen.addEventListener('webglcontextlost', lost)
    screen.addEventListener('webglcontextrestored', open)
    sizeObserver?.observe(screen)
    window.addEventListener('resize', resize)
    const view = typeof IntersectionObserver === 'function' ? new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) { view?.disconnect(); void open() }
    }) : null
    if (view) view.observe(screen)
    else if (typeof image.decode === 'function') void open()
    return () => {
      live = false
      renderer.current = null
      view?.disconnect()
      sizeObserver?.disconnect()
      window.removeEventListener('resize', resize)
      screen.removeEventListener('webglcontextlost', lost)
      screen.removeEventListener('webglcontextrestored', open)
      world?.dispose()
    }
  }, [currentFrame, renderer, setSourceError])

  const description = ready
    ? 'Simulasi rol film 3D. Bingkai mengikuti film, lalu klip vertikal terangkat dari rol.'
    : 'Cuplikan lanskap dengan bingkai potong.'
  return <div className={styles.viewport} data-renderer={ready ? 'webgl' : 'poster'} role="img"
    aria-label={sourceError ? 'Gambar contoh belum tersedia.' : description}>
    <div className={styles.poster}>
      <img ref={poster} src={FOOTAGE.src} alt="" width={FOOTAGE.width} height={FOOTAGE.height}
        fetchPriority="high" onLoad={() => setSourceError(false)} onError={() => setSourceError(true)} />
      <span className={styles.posterGate} />
    </div>
    <canvas ref={canvas} width={960} height={450} aria-hidden="true" />
    {sourceError && <span className={styles.imageError}>Gambar contoh belum tersedia.</span>}
  </div>
}
