'use client'

import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { Pause, Play } from 'lucide-react'
import { DURATION, EXPORT_PREVIEW_TIME, PORTRAIT_FRACTION, SOURCE_IMAGE_POSITION, STAGES, STAGE_SECONDS, frameAt } from './transport/state'
import { TransportViewport, type FrameRenderer } from './TransportViewport'
import { FramingControl } from './FramingControl'
import { PromptClipExample } from './PromptClipExample'
import { usePlayback } from './usePlayback'
import styles from './home.module.css'
import motion from './motion.module.css'

const stageGlyphs = [motion.feed, motion.select, motion.eject] as const

export function FilmDemo() {
  const panel = useRef<HTMLElement>(null)
  const currentFrame = useRef(frameAt(0))
  const renderer = useRef<FrameRenderer>(null)
  const scrubber = useRef<HTMLInputElement>(null)
  const [second, setSecond] = useState(0)
  const [sourceError, setSourceError] = useState(false)
  const { playing, setPlaying, active } = usePlayback(panel)
  const stage = Math.min(STAGES.length - 1, Math.floor(second / STAGE_SECONDS))
  const update = useCallback((seconds: number, framing = currentFrame.current.framing) => {
    const frame = frameAt(seconds, framing)
    currentFrame.current = frame
    renderer.current?.(frame)
    if (scrubber.current) scrubber.current.valueAsNumber = frame.seconds
    panel.current?.style.setProperty('--elapsed', String(frame.seconds / DURATION * 100) + '%')
    panel.current?.style.setProperty('--crop-width', frame.cropWidth * 100 + '%')
    panel.current?.style.setProperty('--crop-left', frame.cropLeft * 100 + '%')
    const value = Math.floor(frame.seconds)
    setSecond(previous => previous === value ? previous : value)
  }, [])

  useEffect(() => {
    if (!active) return
    let id = 0
    let previous: number | null = null
    const tick = (now: number) => {
      if (previous === null) previous = now
      const delta = now - previous
      if (delta >= 1000 / 30) {
        previous = now
        update((currentFrame.current.seconds + delta / 1000) % DURATION)
      }
      id = requestAnimationFrame(tick)
    }
    id = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(id)
  }, [active, update])

  return <section ref={panel} id="cara-kerja" aria-labelledby="workflow-title" className={styles.demo} style={{
    '--source-y': SOURCE_IMAGE_POSITION * 100 + '%', '--portrait-width': PORTRAIT_FRACTION * 100 + '%',
  } as CSSProperties}>
    <header className={styles.demoHeader}>
      <h2 id="workflow-title">Cara potong klip</h2>
      <span className={styles.demoMode}>16:9 ke 9:16</span>
    </header>
    <TransportViewport currentFrame={currentFrame} renderer={renderer} sourceError={sourceError} setSourceError={setSourceError} />
    <div className={styles.transportBar}>
      <button className={styles.square} type="button" aria-label={playing ? 'Jeda simulasi' : 'Putar simulasi'}
        onClick={() => setPlaying(!playing)}>{playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}</button>
      <label htmlFor="sim-time" className={styles.positionLabel}>Posisi<span className="sr-only"> simulasi</span></label>
      <div className={styles.seekArea}>
        <div className={styles.ruler} aria-hidden="true"><span /></div>
        <input id="sim-time" ref={scrubber} type="range" min={0} max={DURATION} step={0.1} defaultValue={0}
          aria-valuetext={second + ' dari ' + DURATION + ' detik'}
          onChange={event => { setPlaying(false); update(event.currentTarget.valueAsNumber) }} />
      </div>
      <span className={styles.clock} aria-hidden="true">00:{String(second).padStart(2, '0')} <span>/ 00:{DURATION}</span></span>
    </div>
    <div className={styles.stageKeys} role="group" aria-label="Tahap simulasi">
      {STAGES.map((item, index) => <button key={item.name} type="button" aria-pressed={stage === index}
        onClick={() => { setPlaying(false); update(item.previewTime) }}>
        <span className={`${motion.glyph} ${stageGlyphs[index]}`} aria-hidden="true"
          data-current={stage === index} data-running={active && stage === index}><span /></span>{item.name}
      </button>)}
    </div>
    <div className={styles.stageDetail}>
      <div className={styles.stageNotes}>
        {STAGES.map((item, index) => <p key={item.name} className={styles.stageNote} aria-hidden={stage !== index}>
          <strong>{item.action}.</strong> {item.detail}
        </p>)}
      </div>
      <FramingControl disabled={sourceError} onFrame={position => { setPlaying(false); update(EXPORT_PREVIEW_TIME, position) }} />
    </div>
    <PromptClipExample />
  </section>
}
