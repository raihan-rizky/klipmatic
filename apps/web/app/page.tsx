import { UrlForm } from '@/components/UrlForm'
import { ClipShowcase } from '@/components/home/ClipShowcase'
import { HowToUse } from '@/components/home/HowToUse'
import { PromptVideoGuide } from '@/components/home/PromptVideoGuide'
import { StyleReel } from '@/components/home/StyleReel'
import styles from '@/components/home/home.module.css'

export const metadata = {
  title: 'Klip AI untuk Shorts, Reels, dan TikTok',
}

export default function Home() {
  return <div className={styles.home}>
    <div className={styles.workbench}>
      <section className={styles.intake} aria-labelledby="home-title">
        <h1 id="home-title">Video panjang{' '}<br />jadi klip pendek{' '}<br /><em>siap tayang.</em></h1>
        <p className={styles.intro}>
          AI memilih momen terbaik dan membuat caption. Edit dengan prompt, lalu unduh klip 9:16 untuk Shorts, Reels, atau TikTok.
        </p>
        <div id="url-video" className={styles.intakeForm}><UrlForm /></div>
      </section>
      <ClipShowcase />
    </div>
    <HowToUse />
    <StyleReel />
    <PromptVideoGuide />
    <footer className={styles.credits}>
      Foto contoh dari <a href="https://images.nasa.gov/">NASA</a> dan NASA/Joel Kowsky.
    </footer>
  </div>
}
