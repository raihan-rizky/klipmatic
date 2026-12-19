'use client'

import { useEffect, useRef } from 'react'
import { createLayerCanvasRenderer } from '../../../../packages/hyperframes/src/layer-canvas'
import { makeLayer, type Composition, type ShapeLayer } from '../../../../packages/hyperframes/src/layers'
import type { LunaProfile } from '../../../../packages/hyperframes/src/luna-profiles'
import styles from './hyperframes.module.css'

const WIDTH = 270
const HEIGHT = 480
const FRAMES = 72
const arrival = { hold: 34, steps: 28, build: 40, rapid: 16, trace: 45, compare: 30, flow: 52 }

function example(profile: LunaProfile): Composition {
  const detail = profile.framing === 'detail'
  const vertical = profile.framing === 'vertical'
  const grid = profile.framing === 'grid'
  const compare = profile.framing === 'split'
  const background = { ...makeLayer('background', 'ground', 0, FRAMES), color: profile.background }
  const origin = { ...makeLayer('shape', 'origin', 0, FRAMES), shape: 'rectangle' as const, color: profile.ink, opacity: .3,
    x: grid ? .38 : .21, y: vertical ? .28 : .49, width: detail ? .35 : .19, height: .105 }
  const piece: ShapeLayer = { ...makeLayer('shape', 'piece', 0, FRAMES), color: profile.ink,
    x: compare ? .56 : detail ? .50 : .24, y: vertical ? .6 : .37, width: detail ? .35 : .19, height: detail ? .22 : .105,
    shape: grid || compare ? 'rectangle' : 'ellipse', easing: profile.easing,
    keyframes: [[0, 0, 0, .88, 0, 1, 1],
      [arrival[profile.rhythm], vertical ? 0 : compare ? -.14 : .24, vertical ? -.23 : .02, 1, detail ? 16 : 0, 1, 1],
      [100, vertical ? 0 : compare ? -.14 : .24, vertical ? -.23 : .02, 1, detail ? 16 : 0, 1, 1]] }
  const guide: ShapeLayer = { ...makeLayer('shape', 'guide', 0, FRAMES), color: profile.ink, opacity: .5, x: 0, y: 0, width: 1, height: 1,
    link: { from: 'origin', to: 'piece', style: profile.framing === 'overview' ? 'measure' : 'arrow' } }
  return { version: 1, output: { width: WIDTH, height: HEIGHT, duration: 10, fps: 30 }, groups: [],
    layers: detail ? [background, origin, piece] : [background, guide, origin, piece] }
}

export function MotionStyleSample({ profile }: { profile: LunaProfile }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const animation = useRef(0)
  const renderer = useRef<ReturnType<typeof createLayerCanvasRenderer> | null>(null)

  useEffect(() => {
    if (typeof CanvasRenderingContext2D === 'undefined') return
    const context = canvas.current?.getContext('2d')
    if (!context) return
    renderer.current = createLayerCanvasRenderer(context, example(profile), { image: () => undefined })
    renderer.current.draw(22)
    return () => { cancelAnimationFrame(animation.current); renderer.current = null }
  }, [profile])

  function play() {
    cancelAnimationFrame(animation.current)
    const start = performance.now()
    function tick(now: number) {
      const frame = Math.min(FRAMES - 1, Math.floor((now - start) * .03))
      renderer.current?.draw(frame)
      if (frame + 1 < FRAMES) animation.current = requestAnimationFrame(tick)
    }
    animation.current = requestAnimationFrame(tick)
  }

  return <>
    <canvas ref={canvas} width={WIDTH} height={HEIGHT} className={styles.motionSample} role="img" aria-label={'Contoh gerak ' + profile.name} />
    <button type="button" className={styles.secondary} onClick={play}>Putar contoh</button>
  </>
}
