'use client'

import { useEffect, useRef, useState } from 'react'
import examples from '../../../../packages/hyperframes/assets/style-examples.json'
import type { LunaProfile } from '../../../../packages/hyperframes/src/luna-profiles'
import { Palette } from './StyleSample'
import styles from './hyperframes.module.css'

type Example = { poster: string; clip: string; description: string; width: number; height: number }
const byId: Readonly<Record<string, Example>> = examples
const labels = { poster: 'Putar contoh', loading: 'Memuat contoh…', playing: 'Jeda', paused: 'Lanjutkan', ended: 'Putar ulang', failed: 'Coba lagi' }

function SamplePlayer({ example }: { example: Example }) {
  const [state, setState] = useState<keyof typeof labels>('poster')
  const [posterFailed, setPosterFailed] = useState(false)
  const video = useRef<HTMLVideoElement | null>(null)
  const showingVideo = state !== 'poster' && state !== 'failed'

  useEffect(() => {
    const element = video.current
    if (!showingVideo || !element) return
    let active = true
    element.src = example.clip
    void element.play().catch(() => { if (active) setState('failed') })
    return () => {
      active = false
      element.pause()
      element.removeAttribute('src')
      element.load()
    }
  }, [showingVideo, example.clip])

  function play(element: HTMLVideoElement) {
    setState('loading')
    void element.play().catch(() => { if (video.current === element) setState('failed') })
  }

  function toggle() {
    const element = video.current
    if (!element) {
      setState('loading')
    } else if (state === 'playing') {
      element.pause()
    } else {
      if (state === 'ended') element.currentTime = 0
      play(element)
    }
  }

  return <>
    <div className={styles.motionSample} style={{ aspectRatio: example.width + ' / ' + example.height }}>
      {showingVideo ? <video ref={video} poster={posterFailed ? undefined : example.poster} playsInline muted
        aria-label={example.description}
        onPlaying={() => setState('playing')} onPause={event => { if (!event.currentTarget.ended) setState('paused') }}
        onEnded={() => setState('ended')} onError={() => setState('failed')} />
      : posterFailed ? <p>{example.description}</p>
      : <img src={example.poster} alt={example.description} width={example.width} height={example.height}
          onError={() => setPosterFailed(true)} />}
    </div>
    {state === 'failed' && <p role="status">Contoh gagal dimuat.</p>}
    <button type="button" className={styles.secondary} disabled={state === 'loading'} onClick={toggle}>{labels[state]}</button>
  </>
}

export function MotionStyleSample({ profile }: { profile: LunaProfile }) {
  const example = byId[profile.id]
  if (!example) return <p>{profile.direction}</p>
  return <>
    <a className={styles.textLink} href={profile.sourceUrl} target="_blank" rel="noreferrer">{profile.sourceName}</a>
    <SamplePlayer key={profile.id} example={example} />
    <p>{profile.direction}</p>
    {profile.palette && <Palette colors={profile.palette} />}
    <details className={styles.sampleCredit}>
      <summary>Kredit contoh</summary>
      {profile.sourceId
        ? <p>Explainer Video · Crazy Mei. <a href="/style-examples/DOORLESS-LICENSE.txt" target="_blank" rel="noreferrer">Lisensi MIT</a>.</p>
        : <p><a href="https://github.com/lemomo-ai/lemo-opuscar" target="_blank" rel="noreferrer">Lemo-Opuscar by Lemomo (LemoLab)</a>.
          {' '}Cuplikan dipotong, diperkecil, dan dibisukan. <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</a>
          {' · '}<a href={'/style-examples/' + profile.sourceUrl?.split('/').pop() + '-CREDITS.txt'} target="_blank" rel="noreferrer">Kredit film</a>.</p>}
    </details>
  </>
}
