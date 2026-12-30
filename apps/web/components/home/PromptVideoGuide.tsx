'use client'

import Link from 'next/link'
import { useRef, useState } from 'react'
import { PromptMotionPreview } from './PromptMotionPreview'
import { promptMotionExamples } from './promptMotionExamples'
import { usePlayback } from './usePlayback'
import styles from './promptVideoGuide.module.css'

const steps = [
  ['prompt', 'Prompt'],
  ['code', 'Kode AI'],
  ['render', 'HyperFrames'],
  ['export', 'MP4'],
] as const

export function PromptVideoGuide() {
  const workbench = useRef<HTMLDivElement>(null)
  const playback = usePlayback(workbench)
  const [selected, setSelected] = useState(0)
  const [copyStatus, setCopyStatus] = useState<{ index: number; message: string } | null>(null)
  const example = promptMotionExamples[selected]!
  const isWebGL = example.renderer === 'webgl'

  function selectExample(index: number) {
    setSelected(index)
    setCopyStatus(null)
  }

  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(example.prompt)
      setCopyStatus({ index: selected, message: isWebGL ? 'Prompt tersalin.' : 'Prompt tersalin. Tempel di Project prompt.' })
    } catch {
      setCopyStatus({ index: selected, message: 'Gagal menyalin. Kamu bisa pilih teksnya dan salin secara manual.' })
    }
  }

  return (
    <section id="cara-buat-video" aria-labelledby="prompt-video-title" className={styles.guide} tabIndex={-1}>
      <header className={styles.heading}>
        <h2 id="prompt-video-title">Dari prompt ke video</h2>
        <p>Tulis gerakan yang kamu mau. AI menyusun kode komposisi, lalu HyperFrames merender videonya.</p>
      </header>

      <div className={styles.workbench} ref={workbench} data-motion-active={playback.active}>
        <div className={styles.script}>
          <div className={styles.prompt}>
            <div className={styles.promptHeader}>
              <h3>Contoh prompt</h3>
              <button type="button" className={styles.copy} onClick={() => void copyPrompt()}>Salin prompt</button>
            </div>
            <blockquote className={styles.quote}>{example.prompt}</blockquote>
            <p className={styles.copyStatus} role="status">{copyStatus?.index === selected ? copyStatus.message : ''}</p>
          </div>
          <div className={styles.source}>
            <h3>{isWebGL ? 'Potongan kode demo WebGL' : 'Potongan kode HyperFrames'}</h3>
            <pre><code>{example.excerpt}</code></pre>
            <p>{isWebGL
              ? 'Ukuran cincin dan jumlah putaran per loop.'
              : <><code>start</code> dan <code>end</code> menandai frame awal dan akhir efek.</>}</p>
          </div>
        </div>

        <PromptMotionPreview selected={selected} onSelect={selectExample} playback={playback} />
        <div className={styles.workflow}>
          <ol className={styles.flow} role="list" aria-label="Alur pembuatan video">
            {steps.map(([icon, label]) => (
              <li key={icon}>
                <span className={styles.flowGlyph} data-icon={icon} aria-hidden="true"><span /></span>
                {label}
              </li>
            ))}
          </ol>
          <Link className={styles.editor} href="/editor">Buka editor video</Link>
        </div>
      </div>
    </section>
  )
}
