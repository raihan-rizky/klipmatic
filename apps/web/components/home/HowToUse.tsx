'use client'

import { useEffect, useRef, useState } from 'react'
import { ArrowRight, ArrowUpRight, Link2, Pause, Play, Repeat1, Type } from 'lucide-react'
import { FilmDemo, useFilmClock } from './FilmDemo'
import { GuideIllustration } from './GuideIllustration'
import { PromptClipExample } from './PromptClipExample'
import { DEFAULT_FRAMING, STAGES } from './transport/state'
import { usePlayback } from './usePlayback'
import styles from './howToUse.module.css'

const routes = {
  idea: {
    label: 'Dari prompt',
    title: 'Ubah ide jadi video',
    steps: [
      ['prompt', 'Tulis ide video', <>Ceritakan video yang ingin kamu buat di <b>Project prompt</b>. Atur format dan durasi di <b>Settings</b>.</>],
      ['swatches', 'Pilih gaya', <>Coba gaya di editor atau cari referensi di <b>Pustaka gaya</b>.</>],
      ['timeline', 'Putar hasilnya', <>Pilih <b>Generate preview</b>. Sesuaikan waktu tiap layer, lalu ekspor ke MP4.</>],
    ],
    href: '/editor', action: 'Mulai dari prompt',
    example: '#cara-buat-video', exampleLabel: 'Lihat contoh prompt',
  },
  video: {
    label: 'Dari link video',
    title: 'Potong video dengan AI',
    steps: [
      ['link', 'Masukkan link', <>Tempel link YouTube, TikTok, atau Google Drive, lalu pilih <b>Cari klip terbaik</b>.</>],
      ['transcript', 'Pilih sorotan', <>AI mencari momen menarik dari transkrip. Tonton cuplikannya, lalu pilih <b>Edit klip</b>.</>],
      ['crop', 'Edit dan ekspor', <>Atur crop 9:16 dan caption. Tambahkan judul lewat prompt, lalu pilih <b>Ekspor MP4</b>.</>],
    ],
    href: '#url', action: 'Tempel link video',
    example: '#cara-kerja', exampleLabel: 'Lihat simulasi',
  },
} as const

type Route = keyof typeof routes

export function HowToUse() {
  const [route, setRoute] = useState<Route>('video')
  const [ideaStep, setIdeaStep] = useState(0)
  const [repeat, setRepeat] = useState<{ index: number; playing: boolean; resumeAt: number } | null>(null)
  const guide = routes[route]
  const sheet = useRef<HTMLDivElement>(null)
  const sequence = usePlayback(sheet)
  const { ready, reducedMotion } = sequence
  const playing = repeat?.playing ?? sequence.playing
  const active = playing && sequence.onScreen
  const video = route === 'video'
  const film = useFilmClock(active && video, repeat?.index)
  const current = repeat?.index ?? (video ? film.stage : ideaStep)
  const action = ready && playing ? 'Jeda' : 'Putar'

  useEffect(() => {
    if (reducedMotion) setRepeat(null)
  }, [reducedMotion])

  function selectRoute(value: Route) {
    setRoute(value)
    setIdeaStep(0)
    setRepeat(null)
    film.seek(0, DEFAULT_FRAMING)
  }

  function togglePlayback() {
    if (!repeat) {
      sequence.setPlaying(value => !value)
      return
    }
    setRepeat({ ...repeat, playing: !repeat.playing })
    if (repeat.playing) sequence.setPlaying(false)
  }

  function repeatStep(index: number) {
    if (repeat?.index === index) {
      if (video) film.seek(repeat.resumeAt)
      setRepeat(null)
      return
    }
    const resumeAt = repeat?.resumeAt ?? film.currentFrame.current.seconds
    setRepeat({ index, playing: true, resumeAt })
    if (video) film.seek(STAGES[index]!.previewTime)
  }

  function holdFrame(seconds: number, framing?: number) {
    setRepeat(null)
    sequence.setPlaying(false)
    film.seek(seconds, framing)
  }

  return <section id="how-to-use" className={styles.guide} aria-labelledby="how-title">
    <div className={styles.rail}>
      <h2 id="how-title">Cara <em>kerja</em></h2>
      <fieldset className={styles.routes}>
        <legend className="sr-only">Pilih sumber video</legend>
        {(['video', 'idea'] as const).map(value => <label key={value} className={styles.route}>
          <input type="radio" name="how-route" value={value} checked={route === value}
            onChange={() => selectRoute(value)} aria-controls="how-sheet" />
          {value === 'video' ? <Link2 aria-hidden="true" /> : <Type aria-hidden="true" />}
          {routes[value].label}
        </label>)}
      </fieldset>
    </div>
    <div id="how-sheet" ref={sheet} className={styles.sheet}>
      <div className={styles.instructions}>
        <div className={styles.sheetHeading}>
          <h3 aria-live="polite">{guide.title}</h3>
          <button className={styles.playback} type="button" disabled={!ready}
            aria-label={action + ' animasi langkah'} title={action + ' animasi langkah'} aria-controls="how-steps"
            onClick={togglePlayback}>
            {ready && playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
          </button>
        </div>
        <p id="how-repeat-help" className="sr-only">Pilih langkah untuk mengulanginya. Pilih lagi untuk kembali ke urutan.</p>
        <ol id="how-steps" className={styles.steps} data-cues-running={active} aria-describedby="how-repeat-help">
          {guide.steps.map(([cue, title, instruction], index) => {
            const selected = repeat?.index === index
            const isCurrent = current === index
            const label = 'Ulangi langkah ' + title
            return <li key={cue} data-guide-current={isCurrent} aria-current={isCurrent ? 'step' : undefined}>
              <h4>
                <button type="button" className={styles.cueButton} aria-label={label}
                  aria-pressed={selected} aria-describedby={'how-' + cue}
                  title={selected ? 'Kembali ke urutan langkah' : label} disabled={!ready}
                  onClick={() => repeatStep(index)}
                  onAnimationIteration={!video && isCurrent && !repeat && active
                    ? () => setIdeaStep((index + 1) % guide.steps.length) : undefined}>
                  <GuideIllustration key={selected ? 'repeat' : isCurrent ? 'sequence' : 'still'} name={cue} />
                  {title}
                  <Repeat1 className={styles.repeatMark} aria-hidden="true" />
                </button>
              </h4>
              <p id={'how-' + cue}>{instruction}</p>
            </li>
          })}
        </ol>
        <div className={styles.actions}>
          <a className={styles.jump} href={guide.href}>{guide.action}<ArrowUpRight aria-hidden="true" /></a>
          <a href={guide.example}>{guide.exampleLabel}<ArrowRight aria-hidden="true" /></a>
        </div>
      </div>
      {video
        ? <FilmDemo clock={film} playing={playing} onToggle={togglePlayback} onSeek={holdFrame} />
        : <PromptClipExample />}
    </div>
  </section>
}
