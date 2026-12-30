'use client'

import dynamic from 'next/dynamic'
import { Pause, Play } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import type { Composition } from '../../../../packages/hyperframes/src/layers'
import { PromptShapePreview } from './PromptShapePreview'
import { MOTION_LOOP_FRAMES, MOTION_OUTPUT, MOTION_POSTER_FRAME, promptMotionExamples } from './promptMotionExamples'
import type { usePlayback } from './usePlayback'
import styles from './promptVideoGuide.module.css'

const Canvas = dynamic(() => import('../hyperframes/LayerCanvas'), { ssr: false })
const withoutImages = {}
const screenWidth = 432
const thumbnailWidth = 144
const aspectRatio = MOTION_OUTPUT.width / MOTION_OUTPUT.height
const frameTime = 1000 / MOTION_OUTPUT.fps

function scaleScene(scene: Composition, width: number): Composition {
  return { ...scene, output: { ...scene.output, width, height: width / aspectRatio } }
}

const previews = promptMotionExamples.map(example => example.renderer === 'layers' ? {
  ...example,
  main: scaleScene(example.scene, screenWidth),
  thumbnail: scaleScene(example.scene, thumbnailWidth),
} : example)

function MotionFrame({ index, frame, small = false }: { index: number; frame: number; small?: boolean }) {
  const example = previews[index]!
  const offset = (frame + index * 12) % MOTION_LOOP_FRAMES
  if (example.renderer === 'webgl') {
    const width = small ? thumbnailWidth : screenWidth
    return <PromptShapePreview progress={offset / MOTION_LOOP_FRAMES} width={width} height={width / aspectRatio} />
  }
  return (
    <div className={styles.layerPreview}>
      {!small && <span className={styles.screenLabel} aria-hidden="true">{example.name}</span>}
      <Canvas scene={small ? example.thumbnail : example.main} frame={offset} images={withoutImages} />
    </div>
  )
}

export function PromptMotionPreview({ selected, onSelect, playback }: {
  selected: number
  onSelect: (index: number) => void
  playback: ReturnType<typeof usePlayback>
}) {
  const screenId = useId()
  const tick = useRef(MOTION_POSTER_FRAME)
  const [frame, setFrame] = useState(MOTION_POSTER_FRAME)
  const [loaded, setLoaded] = useState(false)
  const { playing, setPlaying, ready, inView, active } = playback
  const name = promptMotionExamples[selected]!.name

  useEffect(() => {
    if (inView && typeof CanvasRenderingContext2D !== 'undefined') setLoaded(true)
  }, [inView])

  useEffect(() => {
    if (!active || !loaded) return
    let id = 0
    let last: number | undefined
    const advance = (now: number) => {
      last ??= now
      const frames = Math.floor((now - last) / frameTime)
      if (frames > 0) {
        last += frames * frameTime
        tick.current = (tick.current + frames) % MOTION_LOOP_FRAMES
        setFrame(tick.current)
      }
      id = requestAnimationFrame(advance)
    }
    id = requestAnimationFrame(advance)
    return () => cancelAnimationFrame(id)
  }, [active, loaded])

  return (
    <figure className={styles.monitor}>
      <figcaption className={styles.monitorHeader}>
        <span>{name}</span>
        <span className={styles.format}>9:16</span>
        <button type="button" className={styles.playback} disabled={!ready || !loaded}
          aria-label={playing ? 'Jeda contoh gerak' : 'Putar contoh gerak'}
          onClick={() => setPlaying(!playing)}>
          {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
          {playing ? 'Jeda' : 'Putar'}
        </button>
      </figcaption>
      <div className={styles.previewBoard}>
        <div id={screenId} className={styles.screen} aria-label={'Pratinjau ' + name} role="img">
          {loaded
            ? <MotionFrame index={selected} frame={frame} />
            : <span className={styles.screenLabel}>{name}</span>}
        </div>
        <div className={styles.filmstrip} role="group" aria-label="Contoh motion graphics">
          {promptMotionExamples.map((example, index) => (
            <div className={styles.sample} key={example.name}>
              <div className={styles.thumbnail} aria-hidden="true">
                {loaded && <MotionFrame index={index} frame={frame} small />}
              </div>
              <button type="button" aria-pressed={index === selected} aria-controls={screenId}
                onClick={() => onSelect(index)}>{example.name}</button>
            </div>
          ))}
        </div>
      </div>
    </figure>
  )
}
