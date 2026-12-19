'use client'

import { useEffect, useRef } from 'react'
import type { ActionScene } from '../../../../packages/hyperframes/src/action-scene/data'
import { drawAction } from '../../../../packages/hyperframes/src/action-scene/main'
import type { MotionStyleId } from '../../../../packages/hyperframes/src/motion-styles'
import styles from './hyperframes.module.css'

const scene: ActionScene = {
  stage: 'table', shot: 'detail', subject: 'jug',
  before: 'An empty cup sits under the spout.',
  action: 'The kettle pours into the cup.',
  payoff: 'The cup is full.',
  actors: [
    { id: 'jug', model: 'kettle', target: 'cup', keys: [[0, -.85, 0, 90, 'still'], [16, -.85, 0, 90, 'pour'], [73, -.85, 0, 90, 'pour'], [100, -.85, 0, 90, 'still']] },
    { id: 'cup', model: 'mug', keys: [[0, .75, 0, 0, 'empty'], [19, .75, 0, 0, 'empty'], [75, .75, 0, 0, 'full'], [100, .75, 0, 0, 'full']] },
  ],
}

export function MotionStyleSample({ style }: { style: MotionStyleId }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const animation = useRef(0)
  const width = 270, height = 480, frames = 66

  function paint(frame: number) {
    if (typeof CanvasRenderingContext2D === 'undefined') return
    const ctx = canvas.current?.getContext('2d')
    if (ctx) drawAction(ctx, { ...scene, motionStyle: style }, width, height, frame, 0, frames, 30)
  }

  useEffect(() => {
    paint(15)
    return () => cancelAnimationFrame(animation.current)
  }, [style])

  function play() {
    cancelAnimationFrame(animation.current)
    const start = performance.now()
    function step(now: number) {
      const frame = Math.min(frames - 1, Math.floor((now - start) * .03))
      paint(frame)
      if (frame + 1 < frames) animation.current = requestAnimationFrame(step)
    }
    animation.current = requestAnimationFrame(step)
  }

  return <>
    <canvas ref={canvas} width={width} height={height} className={styles.motionSample} role="img" aria-label="Contoh animasi teko dan cangkir" />
    <button type="button" className={styles.secondary} onClick={play}>Putar contoh</button>
  </>
}
