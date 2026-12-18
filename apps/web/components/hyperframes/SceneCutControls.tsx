'use client'

import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { MIN_SCENE_TRANSITION_FRAMES, type SceneCut, type SceneTransition } from '../../../../packages/hyperframes/src/scene-transitions'
import styles from './layerEditor.module.css'

export const sceneCutLabels = { cut: 'Cut', 'fade-through-color': 'Fade through color', wipe: 'Wipe' } as const
const choices = ['cut', 'fade-through-color', 'wipe'] as const

export function SceneCutControls({ cut, anchor, fps = 30, onPreview, onApply, onClose }: {
  cut: SceneCut; anchor: HTMLButtonElement; fps?: number
  onPreview: (transition: SceneTransition | null) => void
  onApply: (transition: SceneTransition | null) => void
  onClose: () => void
}) {
  const [style, setStyle] = useState<keyof typeof sceneCutLabels>(cut.transition?.style ?? 'cut')
  const [duration, setDuration] = useState(cut.transition?.durationFrames ?? 9)
  const [anchorPosition, setAnchorPosition] = useState<CSSProperties>({})
  const root = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose

  useEffect(() => {
    const mobile = window.matchMedia?.('(max-width: 760px)')
    const position = () => {
      const rect = anchor.getBoundingClientRect()
      const width = root.current?.offsetWidth || 304
      const height = root.current?.offsetHeight || 260
      setAnchorPosition({ '--cut-left': `${Math.max(12, Math.min(window.innerWidth - width - 12, rect.left + rect.width / 2 - width / 2))}px`,
        '--cut-top': `${rect.bottom + height + 12 > window.innerHeight ? Math.max(12, rect.top - height - 8) : rect.bottom + 8}px` } as CSSProperties)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      close.current()
    }
    const clickOutside = (event: PointerEvent) => {
      if (mobile?.matches || !(event.target instanceof Element) || root.current?.contains(event.target) || event.target.closest('[data-scene-cut]')) return
      close.current()
    }
    position()
    root.current?.querySelector<HTMLElement>('button[aria-pressed="true"]')?.focus({ preventScroll: true })
    const resize = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(position) : undefined
    if (root.current) resize?.observe(root.current)
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    document.addEventListener('keydown', escape)
    document.addEventListener('pointerdown', clickOutside)
    return () => {
      resize?.disconnect()
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', position, true)
      document.removeEventListener('keydown', escape)
      document.removeEventListener('pointerdown', clickOutside)
    }
  }, [anchor])

  const canTransition = cut.maxFrames >= MIN_SCENE_TRANSITION_FRAMES
  const frames = Math.min(duration, cut.maxFrames)
  const value = style === 'cut' || !canTransition ? null : {
    fromGroupId: cut.from.id, toGroupId: cut.to.id, style, durationFrames: frames,
  }
  return <div ref={root} className={styles.cutControls} role="dialog" aria-label={`Transition from ${cut.from.name} to ${cut.to.name}`} style={anchorPosition}>
    <div className={styles.cutHeading}><strong>{cut.from.name} → {cut.to.name}</strong>
      <button type="button" className={styles.button} aria-label="Close transition controls" onClick={onClose}>×</button>
    </div>
    <div className={styles.cutChoices} role="group" aria-label="Transition style">
      {choices.map(choice => <button key={choice} type="button" className={styles.button} aria-pressed={(value?.style ?? 'cut') === choice}
        disabled={choice !== 'cut' && !canTransition} onClick={() => setStyle(choice)}>{sceneCutLabels[choice]}</button>)}
    </div>
    {value && <label className={styles.label}>Duration <output>{(frames / fps).toFixed(2)} s</output>
      <input className={styles.cutDuration} type="range" min={MIN_SCENE_TRANSITION_FRAMES} max={cut.maxFrames} step={1}
        value={frames} aria-valuetext={`${(frames / fps).toFixed(2)} seconds`} onChange={event => setDuration(Number(event.target.value))} />
    </label>}
    <div className={styles.actions}>
      <button className={styles.button} type="button" disabled={!cut.ready} onClick={() => onPreview(value)}>Preview cut</button>
      <button className={styles.inspectorAction} type="button" onClick={() => onApply(value)}>Apply</button>
    </div>
  </div>
}
