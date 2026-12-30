'use client'

import { useId, useState } from 'react'
import { Plus } from 'lucide-react'
import { FOOTAGE, SOURCE_IMAGE_POSITION } from './transport/state'
import styles from './promptClipExample.module.css'

export function PromptClipExample() {
  const previewId = useId()
  const [showTitle, setShowTitle] = useState(true)

  return <section className={styles.example} aria-label="Contoh edit klip dengan prompt">
    <div className={styles.copy}>
      <h3>Edit klip dengan prompt</h3>
      <p>Tambahkan judul pembuka “Sebelum fajar.”</p>
    </div>
    <div className={styles.switch} role="group" aria-label="Bandingkan hasil edit">
      <button type="button" aria-pressed={!showTitle} aria-controls={previewId} onClick={() => setShowTitle(false)}>
        Klip asli
      </button>
      <button type="button" aria-pressed={showTitle} aria-controls={previewId} onClick={() => setShowTitle(true)}>
        <Plus aria-hidden="true" />Dengan judul
      </button>
    </div>
    <div id={previewId} className={styles.preview} role="img" data-title={showTitle}
      aria-label={showTitle ? 'Klip dengan judul Sebelum fajar.' : 'Klip asli, matahari terbit di pegunungan'}>
      <img src={FOOTAGE.src} width={FOOTAGE.width} height={FOOTAGE.height} alt="" draggable={false}
        style={{ objectPosition: `50% ${SOURCE_IMAGE_POSITION * 100}%` }} />
      {showTitle && <span className={styles.title} aria-hidden="true">Sebelum <span>fajar.</span></span>}
    </div>
  </section>
}
