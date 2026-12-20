import Link from 'next/link'
import { ArrowUpRight } from 'lucide-react'
import { UrlForm } from '@/components/UrlForm'
import { FilmDemo } from '@/components/home/FilmDemo'
import { HowToUse } from '@/components/home/HowToUse'
import { StyleReel } from '@/components/home/StyleReel'
import styles from '@/components/home/home.module.css'

export default function Home() {
  return <div className={styles.home}>
    <div className={styles.workbench}>
      <section className={styles.intake} aria-labelledby="home-title">
        <h1 id="home-title">Video panjang.<br /><span>Ambil <em>intinya.</em></span></h1>
        <p className={styles.intro}>Tempel link video. Pilih sorotan dari transkrip, rapikan caption, lalu ekspor klipnya.</p>
        <div id="url-video" className={styles.intakeForm}><UrlForm /></div>
      </section>
      <FilmDemo />
    </div>
    <StyleReel />
    <HowToUse />
    <footer className={styles.footer}>
      <span>Mau mulai dari ide sendiri?</span>
      <Link href="/editor">Buat video dari prompt <ArrowUpRight aria-hidden="true" /></Link>
    </footer>
  </div>
}
