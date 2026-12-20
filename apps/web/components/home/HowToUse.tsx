'use client'

import { useEffect, useRef, useState } from 'react'
import { CornerRightUp, Link2, Pause, Play, Repeat1, Type } from 'lucide-react'
import { GuideIllustration } from './GuideIllustration'
import { usePlayback } from './usePlayback'
import styles from './howToUse.module.css'

const routes = {
  video: {
    label: 'Dari link video',
    title: 'Potong video jadi klip',
    steps: [
      ['link', 'Masukkan link', <>Tempel link YouTube, TikTok, atau Google Drive. Pilih <b>Cari klip terbaik</b> untuk memulai analisis.</>],
      ['transcript', 'Pilih sorotan', <>Putar pratinjau kandidat dan baca kutipan transkripnya. Pilih <b>Edit klip</b> pada bagian yang ingin kamu ambil.</>],
      ['crop', 'Rapikan potongan', <>Sesuaikan crop dan caption di editor. Pilih <b>Ekspor MP4</b> saat klip siap disimpan.</>],
    ],
    href: '#url', action: 'Tempel link video',
  },
  idea: {
    label: 'Dari ide',
    title: 'Ubah ide jadi video',
    steps: [
      ['swatches', 'Temukan gaya', <>Putar contoh gerak di Pustaka gaya. Pilih <b>Pakai gaya</b> untuk membawa pilihanmu ke editor.</>],
      ['prompt', 'Tulis arahan', <>Isi <b>Project prompt</b> dengan teks dan urutan adegan. Buka <b>Settings</b> untuk mengatur format dan durasi.</>],
      ['timeline', 'Putar hasilnya', <>Pilih <b>Generate preview</b>, lalu tonton hasilnya. Atur waktu tiap layer sebelum mengekspor MP4.</>],
    ],
    href: '#gaya', action: 'Pilih gaya di pustaka',
  },
} as const

type Route = keyof typeof routes

export function HowToUse() {
  const [route, setRoute] = useState<Route>('video')
  const [turn, setTurn] = useState(0)
  const [repeat, setRepeat] = useState<{ index: number; playing: boolean } | null>(null)
  const guide = routes[route]
  const steps = useRef<HTMLOListElement>(null)
  const sequence = usePlayback(steps)
  const { ready, reducedMotion } = sequence
  const playing = repeat?.playing ?? sequence.playing
  const active = playing && sequence.onScreen
  const current = repeat?.index ?? turn
  const action = ready && playing ? 'Jeda' : 'Putar'

  useEffect(() => {
    if (reducedMotion) setRepeat(null)
  }, [reducedMotion])

  function selectRoute(value: Route) {
    setRoute(value)
    setTurn(0)
    setRepeat(null)
  }

  function togglePlayback() {
    if (!repeat) {
      sequence.setPlaying(value => !value)
      return
    }
    setRepeat({ ...repeat, playing: !repeat.playing })
    if (repeat.playing) sequence.setPlaying(false)
  }

  return <section id="how-to-use" className={styles.guide} aria-labelledby="how-title">
    <div className={styles.rail}>
      <h2 id="how-title" lang="en">How To Use</h2>
      <fieldset className={styles.routes}>
        <legend>Mau mulai dari mana?</legend>
        {(['video', 'idea'] as const).map(value => <label key={value} className={styles.route}>
          <input type="radio" name="how-route" value={value} checked={route === value}
            onChange={() => selectRoute(value)} aria-controls="how-sheet" />
          {value === 'video' ? <Link2 aria-hidden="true" /> : <Type aria-hidden="true" />}
          {routes[value].label}
        </label>)}
      </fieldset>
    </div>
    <div id="how-sheet" className={styles.sheet}>
      <div className={styles.sheetHeading}>
        <h3 aria-live="polite">{guide.title}</h3>
        <button className={styles.playback} type="button" disabled={!ready}
          aria-label={action + ' animasi langkah'} title={action + ' animasi langkah'} aria-controls="how-steps"
          onClick={togglePlayback}>
          {ready && playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
          <span>{action} animasi</span>
        </button>
      </div>
      <p id="how-repeat-help" className={styles.hint}>Pilih ilustrasi untuk mengulang satu langkah. Pilih lagi untuk kembali ke urutan.</p>
      <ol id="how-steps" ref={steps} className={styles.steps} data-cues-running={active} aria-describedby="how-repeat-help">
        {guide.steps.map(([cue, title, instruction], index) => {
          const selected = repeat?.index === index
          const isCurrent = current === index
          const label = 'Ulangi langkah ' + title
          return <li key={cue} data-guide-current={isCurrent}>
            <h4>{title}</h4>
            <p>{instruction}</p>
            <button type="button" className={styles.cueButton} aria-label={label} aria-pressed={selected}
              title={selected ? 'Kembali ke urutan langkah' : label} disabled={!ready}
              onClick={() => setRepeat(selected ? null : { index, playing: true })}
              onAnimationIteration={isCurrent && !repeat && active
                ? () => setTurn((index + 1) % guide.steps.length) : undefined}>
              <GuideIllustration key={selected ? 'repeat' : isCurrent ? 'sequence' : 'still'} name={cue} />
              <span className={styles.repeatMark} aria-hidden="true"><Repeat1 /></span>
            </button>
          </li>
        })}
      </ol>
      <a className={styles.jump} href={guide.href}>{guide.action}<CornerRightUp aria-hidden="true" /></a>
    </div>
  </section>
}
