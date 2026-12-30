'use client'

import { useEffect, useRef, useState } from 'react'
import styles from './promptVideoGuide.module.css'

export function PromptShapePreview({ progress, width, height }: { progress: number; width: number; height: number }) {
  const surface = useRef<HTMLCanvasElement>(null)
  const scene = useRef<ReturnType<typeof import('./prompt3d/world').createShapePreview>>(null)
  const current = useRef(progress)
  const [status, setStatus] = useState<'loading' | 'webgl' | 'unavailable'>('loading')
  current.current = progress

  useEffect(() => {
    const canvas = surface.current
    if (!canvas) return
    let mounted = true
    let generation = 0

    const open = async () => {
      const attempt = ++generation
      try {
        const { createShapePreview } = await import('./prompt3d/world')
        if (!mounted || attempt !== generation) return
        scene.current = createShapePreview(canvas)
        scene.current?.render(current.current)
        setStatus(scene.current ? 'webgl' : 'unavailable')
      } catch {
        if (mounted && attempt === generation) setStatus('unavailable')
      }
    }

    function lost(event: Event) {
      event.preventDefault()
      generation++
      scene.current?.dispose()
      scene.current = null
      setStatus('unavailable')
    }

    canvas.addEventListener('webglcontextlost', lost)
    canvas.addEventListener('webglcontextrestored', open)
    void open()
    return () => {
      mounted = false
      canvas.removeEventListener('webglcontextlost', lost)
      canvas.removeEventListener('webglcontextrestored', open)
      scene.current?.dispose()
      scene.current = null
    }
  }, [])

  useEffect(() => { scene.current?.render(progress) }, [progress])

  return (
    <div className={styles.shapePreview} data-renderer={status}>
      <canvas ref={surface} width={width} height={height} aria-hidden="true" />
      {status !== 'webgl' && <span>{status === 'loading' ? 'Memuat pratinjau 3D…' : 'Pratinjau 3D memerlukan WebGL.'}</span>}
    </div>
  )
}
