'use client'

import { useId, useState, type ReactNode } from 'react'
import { Sparkles } from 'lucide-react'
import { FOOTAGE } from './transport/state'
import styles from './promptClipExample.module.css'

export function PromptClipExample({ children }: { children?: ReactNode }) {
  const previewId = useId()
  const [showTitle, setShowTitle] = useState(true)

  return <section className={styles.example} aria-label="Contoh edit klip dengan prompt" data-standalone={!children}>
    <div className={styles.stage}>
      {children ?? <div className={styles.script}>
        <h3><Sparkles aria-hidden="true" />Project prompt</h3>
        <p>Buat video vertikal tentang matahari terbit dari orbit Bumi. Munculkan judul saat cahaya pertama terlihat.</p>
      </div>}
      <div id={previewId} className={styles.preview} role="img" data-title={showTitle}
        aria-label={showTitle ? 'Klip dengan judul Sebelum fajar.' : 'Klip asli, matahari terbit dari orbit Bumi'}>
        <div className={styles.footage}>
          <img src={FOOTAGE.src} width={FOOTAGE.width} height={FOOTAGE.height} alt="" draggable={false} />
        </div>
        {showTitle && <div aria-hidden="true" className={styles.treatment}>
          <span className={styles.orbit} />
          <span className={styles.title}>Sebelum <em>fajar.</em></span>
        </div>}
        <span className={styles.ratio} aria-hidden="true">9:16</span>
      </div>
    </div>
    <div className={styles.edit}>
      <p><Sparkles aria-hidden="true" />Tambahkan judul pembuka “Sebelum fajar.”</p>
      <div className={styles.switch} role="group" aria-label="Bandingkan hasil edit">
        <button type="button" aria-pressed={!showTitle} aria-controls={previewId} onClick={() => setShowTitle(false)}>
          Klip asli
        </button>
        <button type="button" aria-pressed={showTitle} aria-controls={previewId} onClick={() => setShowTitle(true)}>
          Dengan judul
        </button>
      </div>
    </div>
  </section>
}
