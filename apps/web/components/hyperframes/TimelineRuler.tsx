'use client'

import { useId, type CSSProperties, type ReactNode, type RefObject } from 'react'
import styles from './layerEditor.module.css'

export function TimelineRuler({ start = 0, end, last = end, value, step, tickInterval, width, showEnd, wellRef, rowClassName, rowStyle, labelClassName, wellClassName, formatTick, formatValue, onSeek, children }: {
  start?: number
  end: number
  last?: number
  value: number
  step: number
  tickInterval?: number
  width?: number
  showEnd?: boolean
  rowClassName?: string
  rowStyle?: CSSProperties
  labelClassName?: string
  wellClassName?: string
  wellRef?: RefObject<HTMLDivElement | null>
  formatTick: (value: number) => string
  formatValue: (value: number) => string
  onSeek: (value: number) => void
  children?: ReactNode
}) {
  const id = useId()
  const span = end - start
  const position = span > 0 ? Math.min(1, Math.max(0, (value - start) / span)) : 0
  const tickStep = tickInterval ?? (span > 0 ? span / 4 : 1)
  const ticks = Array.from({ length: Math.floor(span / tickStep) + 1 }, (_, index) => index * tickStep)
  const marks = showEnd && width && span > 0
    ? [...ticks.filter(elapsed => elapsed === 0 || (span - elapsed) / span * width >= 60), span]
    : ticks

  return <div className={[styles.ruler, rowClassName].filter(Boolean).join(' ')} style={rowStyle}>
    <label data-pinned-label htmlFor={id} className={labelClassName}>Playhead</label>
    <div ref={wellRef} className={[styles.rulerWell, wellClassName].filter(Boolean).join(' ')} style={{ width }}>
      <div className={styles.ticks} aria-hidden="true">
        {marks.map((elapsed, index) => {
          const offset = span > 0 ? elapsed / span : 0
          return <span key={index} data-tick-edge={index === 0 ? 'start' : offset === 1 ? 'end' : undefined}
            style={{ left: `${offset * 100}%` }}>{formatTick(start + elapsed)}</span>
        })}
      </div>
      {children}
      <div className={styles.rulerMark} style={{ left: `${position * 100}%` }} aria-hidden="true" />
      <input id={id} className={styles.seek} type="range" min={start} max={last} step={step}
        value={value} aria-valuetext={formatValue(value)} onChange={event => onSeek(Number(event.currentTarget.value))} />
    </div>
  </div>
}
