'use client'

import { useEffect, useRef, useState } from 'react'
import examples from '../../../../packages/hyperframes/assets/style-examples.json'
import type { LunaProfile } from '../../../../packages/hyperframes/src/luna-profiles'
import styles from './hyperframes.module.css'

type Example = { poster: string; clip: string; description: string }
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
    <div className={styles.motionSample}>
      {showingVideo ? <video ref={video} poster={posterFailed ? undefined : example.poster} playsInline muted
        aria-label={example.description}
        onPlaying={() => setState('playing')} onPause={event => { if (!event.currentTarget.ended) setState('paused') }}
        onEnded={() => setState('ended')} onError={() => setState('failed')} />
      : posterFailed ? <p>{example.description}</p>
      : <img src={example.poster} alt={example.description} width={432} height={768}
          onError={() => setPosterFailed(true)} />}
    </div>
    {state === 'failed' && <p role="status">Contoh gagal dimuat.</p>}
    <button type="button" className={styles.secondary} disabled={state === 'loading'} onClick={toggle}>{labels[state]}</button>
  </>
}

export function MotionStyleSample({ profile }: { profile: LunaProfile }) {
  const example = byId[profile.id]
  return example ? <SamplePlayer key={profile.id} example={example} /> : <p>{profile.direction}</p>
}
