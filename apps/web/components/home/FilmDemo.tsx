'use client'

import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { Pause, Play } from 'lucide-react'
import {
  DURATION, EXPORT_PREVIEW_TIME, PORTRAIT_FRACTION, SOURCE_IMAGE_POSITION, STAGES, STAGE_SECONDS, frameAt,
} from './transport/state'
import { TransportViewport, type FrameRenderer } from './TransportViewport'
import { FramingControl } from './FramingControl'
import { PromptClipExample } from './PromptClipExample'
import styles from './home.module.css'
import motion from './motion.module.css'

const stageGlyphs = [motion.feed, motion.select, motion.eject] as const

export function useFilmClock(active: boolean, loopStage?: number) {
  const panel = useRef<HTMLElement>(null)
  const currentFrame = useRef(frameAt(0))
  const renderer = useRef<FrameRenderer>(null)
  const scrubber = useRef<HTMLInputElement>(null)
  const [second, setSecond] = useState(0)
  const stage = Math.min(STAGES.length - 1, Math.floor(second / STAGE_SECONDS))

  const seek = useCallback((seconds: number, framing = currentFrame.current.framing) => {
    const frame = frameAt(seconds, framing)
    currentFrame.current = frame
    renderer.current?.(frame)
    if (scrubber.current) scrubber.current.valueAsNumber = frame.seconds
    const style = panel.current?.style
    style?.setProperty('--elapsed', frame.seconds / DURATION * 100 + '%')
    style?.setProperty('--crop-width', frame.cropWidth * 100 + '%')
    style?.setProperty('--crop-left', frame.cropLeft * 100 + '%')
    style?.setProperty('--framing', frame.framing * 100 + '%')
    setSecond(Math.floor(frame.seconds))
  }, [])

  useEffect(() => {
    if (!active) return
    const start = loopStage === undefined ? 0 : loopStage * STAGE_SECONDS
    const duration = loopStage === undefined ? DURATION : STAGE_SECONDS
    let id = 0
    let previous: number | null = null
    const tick = (now: number) => {
      if (previous === null) previous = now
      const delta = now - previous
      if (delta >= 1000 / 30) {
        previous = now
        const elapsed = currentFrame.current.seconds - start + delta / 1000
        seek(start + elapsed % duration)
      }
      id = requestAnimationFrame(tick)
    }
    id = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(id)
  }, [active, loopStage, seek])

  return { panel, currentFrame, renderer, scrubber, second, stage, seek, active }
}

type FilmDemoProps = {
  clock: ReturnType<typeof useFilmClock>
  playing: boolean
  onToggle: () => void
  onSeek: (seconds: number, framing?: number) => void
}

export function FilmDemo({ clock, playing, onToggle, onSeek }: FilmDemoProps) {
  const { panel, currentFrame, renderer, scrubber, second, stage, active } = clock
  const [sourceError, setSourceError] = useState(false)

  return <section ref={panel} id="cara-kerja" aria-labelledby="workflow-title" className={styles.demo} style={{
    '--source-y': SOURCE_IMAGE_POSITION * 100 + '%', '--portrait-width': PORTRAIT_FRACTION * 100 + '%',
  } as CSSProperties}>
    <h3 id="workflow-title" className="sr-only">Cara potong klip</h3>
    <PromptClipExample>
      <div className={styles.source}>
        <TransportViewport currentFrame={currentFrame} renderer={renderer} sourceError={sourceError} setSourceError={setSourceError} />
        <FramingControl disabled={sourceError} onFrame={position => onSeek(EXPORT_PREVIEW_TIME, position)} />
      </div>
    </PromptClipExample>
    <div className={styles.transportBar}>
      <button className={styles.square} type="button" aria-label={playing ? 'Jeda simulasi' : 'Putar simulasi'}
        onClick={onToggle}>{playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}</button>
      <label htmlFor="sim-time" className="sr-only">Posisi simulasi</label>
      <div className={styles.seekArea}>
        <div className={styles.ruler} aria-hidden="true"><span /></div>
        <input id="sim-time" ref={scrubber} type="range" min={0} max={DURATION} step={0.1} defaultValue={0}
          aria-valuetext={second + ' dari ' + DURATION + ' detik'}
          onChange={event => onSeek(event.currentTarget.valueAsNumber)} />
      </div>
      <span className={styles.clock} aria-hidden="true">00:{String(second).padStart(2, '0')} <span>/ 00:{DURATION}</span></span>
    </div>
    <div className={styles.stageKeys} role="group" aria-label="Tahap simulasi">
      {STAGES.map((item, index) => <button key={item.name} type="button" aria-pressed={stage === index}
        onClick={() => onSeek(item.previewTime)}>
        <span className={`${motion.glyph} ${stageGlyphs[index]}`} aria-hidden="true"
          data-current={stage === index} data-running={active && stage === index}><span /></span>{item.name}
      </button>)}
    </div>
  </section>
}
