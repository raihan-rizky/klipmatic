import Link from 'next/link'
import { ArrowRight } from 'lucide-react'
import { UrlForm } from '@/components/UrlForm'
import { FilmDemo } from '@/components/home/FilmDemo'
import { HowToUse } from '@/components/home/HowToUse'
import { PromptVideoGuide } from '@/components/home/PromptVideoGuide'
import { StyleReel } from '@/components/home/StyleReel'
import { Button } from '@/components/ui/button'
import styles from '@/components/home/home.module.css'

export default function Home() {
  return <div className={styles.home}>
    <div className={styles.workbench}>
      <section className={styles.intake} aria-labelledby="home-title">
        <h1 id="home-title">Buat video{' '}<br /><span>dari <em>prompt.</em></span></h1>
        <p className={styles.intro}>
          <strong>Mulai dari ide atau link, meski baru pertama kali edit video.</strong>
          Potong video panjang jadi klip, lalu tambahkan adegan yang kamu buat lewat prompt.
        </p>
        <Button asChild className={styles.promptAction}>
          <Link href="/editor">Mulai dari prompt <ArrowRight aria-hidden="true" /></Link>
        </Button>
        <div id="url-video" className={styles.intakeForm}><UrlForm /></div>
      </section>
      <FilmDemo />
    </div>
    <PromptVideoGuide />
    <StyleReel />
    <HowToUse />
  </div>
}
