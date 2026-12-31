'use client'

import { useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Pause, Play, RectangleHorizontal, Sparkles } from 'lucide-react'
import { usePlayback } from './usePlayback'
import motion from './clipMotion.module.css'
import styles from './clipShowcase.module.css'

const examples = [
  {
    image: 'iss030e119777',
    shot: 'aurora',
    subject: 'Aurora dari orbit',
    captions: [['Aurora', 'dari orbit'], ['Cahaya', 'hijau'], ['Di atas', 'awan']],
  },
  {
    image: 'sts099-s-019',
    shot: 'shuttle',
    subject: 'Peluncuran Endeavour',
    captions: [['Menuju', 'angkasa'], ['6', 'astronaut'], ['Satu misi', 'STS-99']],
  },
  {
    image: 'NHQ202211160031',
    shot: 'artemis',
    subject: 'Peluncuran Artemis I',
    captions: [['Misi', 'Artemis I'], ['Langit malam', 'menyala'], ['Orion menuju', 'Bulan']],
  },
] as const

const latitudes = [-.8, -.6, -.4, -.2, 0, .2, .4, .6, .8].map(height => {
  const radius = Math.sqrt(1 - height * height)
  return 'rotateX(90deg) translateZ(' + height * 29 + 'cqi) scale(' + radius + ')'
})

function MotionEdit({ clip, playing }: { clip: typeof examples[number]; playing: boolean }) {
  return <span className={motion.edit} data-shot={clip.shot} data-playing={playing} aria-hidden="true">
    <span className={motion.opening}>
      <img src={'/clip-examples/' + clip.image + '.webp'} width={1280} height={720} alt=""
        draggable={false} fetchPriority="high" />
      <span className={motion.helix}><i /><i /><i /></span>
    </span>
    <span className={motion.space}>
      <span className={motion.globe}>
        <span className={motion.grid}>
          {Array.from({ length: 12 }, (_, i) =>
            <i key={i} style={{ transform: 'rotateY(' + i * 15 + 'deg)' }} />
          )}
          {latitudes.map(transform => <i key={transform} style={{ transform }} />)}
        </span>
        <span className={motion.orbit}><i /></span>
        <span className={motion.orbit}><i /></span>
      </span>
    </span>
    <span className={motion.horizon}>
      <img src="/clip-examples/iss063e058598.webp" width={1280} height={852} alt="" draggable={false} />
      <span className={motion.flare} />
    </span>
    <span className={motion.stars} />
    <span className={motion.wipe} />
    <span className={motion.warp} />
    <span className={motion.titles}>
      {clip.captions.map(([line, emphasis]) =>
        <span className={motion.caption} key={line}><span>{line}</span><b>{emphasis}</b></span>
      )}
    </span>
    <span className={motion.playback}>
      {playing ? <Pause /> : <Play />}
      <span className={motion.progress} />
      00:09
    </span>
  </span>
}

export function ClipShowcase() {
  const stage = useRef<HTMLDivElement>(null)
  const { active, playing, setPlaying, ready, reducedMotion } = usePlayback(stage)
  const [index, setIndex] = useState(1)
  const [edited, setEdited] = useState(true)
  const current = examples[index]!
  const playbackAction = ready && playing ? 'Jeda contoh' : 'Putar contoh'

  function choose(next: number) {
    setIndex((next + examples.length) % examples.length)
    setPlaying(edited && !reducedMotion)
  }

  function compare(showEdit: boolean) {
    if (edited === showEdit) return
    setEdited(showEdit)
    setPlaying(showEdit && !reducedMotion)
  }

  return <section aria-label="Contoh hasil edit AI" className={styles.showcase}>
    <div ref={stage} id="clip-preview" className={styles.stage} data-edited={edited}>
      {examples.map((clip, position) => {
        const selected = index === position
        const side = (position - index + 1 + examples.length) % examples.length
        const action = selected ? playbackAction : 'Pilih contoh'
        return <button type="button" key={clip.image} className={styles.clip}
          data-side={['left', 'center', 'right'][side]}
          disabled={!edited} aria-hidden={!edited} aria-label={action + ' ' + clip.subject}
          onClick={() => selected ? setPlaying(!playing) : choose(position)}>
          {selected && edited
            ? <MotionEdit clip={clip} playing={active} />
            : <img src={'/clip-examples/' + clip.image + '.webp'} width={1280} height={720} alt="" draggable={false} />}
        </button>
      })}
      <div className={styles.source} aria-hidden={edited}>
        <img src={'/clip-examples/' + current.image + '.webp'} width={1280} height={720}
          alt={current.subject + ', video asli 16:9 dengan bingkai potong 9:16'} />
        <span className={styles.crop} />
      </div>
    </div>
    <div className={styles.controls} role="group" aria-label="Bandingkan video asli dan klip">
      <button type="button" aria-label="Contoh sebelumnya" onClick={() => choose(index - 1)}>
        <ArrowLeft aria-hidden="true" />
      </button>
      <div className={styles.mode}>
        <button type="button" aria-pressed={!edited} aria-controls="clip-preview" onClick={() => compare(false)}>
          <RectangleHorizontal aria-hidden="true" />Video asli
        </button>
        <button type="button" aria-pressed={edited} aria-controls="clip-preview" onClick={() => compare(true)}>
          <Sparkles aria-hidden="true" />Hasil AI
        </button>
      </div>
      <button type="button" aria-label="Contoh berikutnya" onClick={() => choose(index + 1)}>
        <ArrowRight aria-hidden="true" />
      </button>
    </div>
    <span className="sr-only" aria-live="polite">
      {current.subject}. {edited ? 'Klip 9:16. ' + current.captions.map(pair => pair.join(' ')).join('. ') : 'Video asli 16:9.'}
    </span>
  </section>
}
