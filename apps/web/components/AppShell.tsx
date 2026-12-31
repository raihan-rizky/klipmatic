import Image from 'next/image'
import Link from 'next/link'
import brandMark from '@/app/icon.svg'
import { StudioNavigation } from './StudioNavigation'
import { TooltipProvider } from '@/components/ui/tooltip'
import styles from './brand.module.css'

export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <TooltipProvider delayDuration={250}>
      <a href="#main-content"
        className="fixed left-4 top-3 z-[100] -translate-y-24 rounded bg-primary px-4 py-3 font-bold text-primary-foreground! hover:underline active:underline focus:translate-y-0">
        Langsung ke konten
      </a>
      <header className="sticky top-0 z-40 border-b border-border bg-background">
        <div className="mx-auto flex min-h-16 max-w-[1344px] items-center gap-4 px-4 py-2 sm:min-h-[76px] sm:gap-6 sm:px-6 lg:gap-10 lg:px-8">
          <Link href="/" aria-label="Klipmatic - Beranda"
            className={`${styles.brand} flex min-h-11 items-center gap-1.5 rounded-sm font-black underline-offset-4 hover:underline active:translate-y-px focus-visible:outline-2 focus-visible:outline-primary`}>
            <Image src={brandMark} width={40} height={40} alt="" loading="eager" className={`${styles.mark} shrink-0`} />
            <span className="text-[1.4rem] leading-none tracking-[-0.035em]">Klipmatic</span>
          </Link>
          <StudioNavigation />
        </div>
      </header>
      <main id="main-content" className="mx-auto min-h-[calc(100vh-65px)] w-full max-w-[1440px] px-4 py-8 sm:px-6 sm:py-12 lg:px-8">
        {children}
      </main>
    </TooltipProvider>
  )
}
