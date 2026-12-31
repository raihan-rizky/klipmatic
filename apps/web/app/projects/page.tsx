import Link from 'next/link'
import { HistoryList } from '@/components/history/HistoryList'
import { StatePanel } from '@/components/StatePanel'
import { Button } from '@/components/ui/button'
import { currentAppUser } from '@/lib/auth/currentUser'
import { tierFor } from '@/lib/generation/access'
import { sql } from '@/lib/db'
import { HISTORY_RETENTION_DAYS, HISTORY_VIEWS, historyHref, isHistoryView, type HistoryView } from '@/lib/history'
import { listHistory } from '@/lib/historyQueries'
import styles from './history.module.css'

export const metadata = { title: 'Riwayat' }
export const dynamic = 'force-dynamic'

const VIEW_LABEL: Record<HistoryView, string> = {
  semua: 'Semua',
  analisis: 'Riwayat Analisis',
  editor: 'Editor Tersimpan',
  video: 'Video Tersimpan',
}

export default async function HistoryPage({ searchParams }: {
  searchParams: Promise<{ view?: string | string[]; after?: string | string[] }>
}) {
  const params = await searchParams
  const view = isHistoryView(params.view) ? params.view : 'semua'
  const after = typeof params.after === 'string' && params.after.length <= 180 ? params.after : undefined
  const user = await currentAppUser()
  if (!user) {
    const login = '/login?' + new URLSearchParams({ returnTo: historyHref(view) })
    return <StatePanel title="Masuk untuk melihat riwayat" description="Analisis, draf editor, dan video tersimpan ada di akunmu."
      action={<Button asChild className={styles.primaryAction}><Link href={login}>Masuk</Link></Button>} />
  }
  if (!user.operator && !(await tierFor(sql, user.guest)).history) return <p>Riwayat sedang dinonaktifkan.</p>
  const page = await listHistory(sql, user.id, view, after)

  return (
    <section className="mx-auto max-w-5xl space-y-6" aria-labelledby="history-title">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 id="history-title" className="text-3xl font-black sm:text-4xl">Riwayat</h1>
          <p className="mt-2 text-sm leading-6 text-muted">Lihat analisis, draf editor, dan video dari {HISTORY_RETENTION_DAYS} hari terakhir.</p>
        </div>
        <Button asChild className={styles.primaryAction}><Link href="/#url-video">Analisis baru</Link></Button>
      </header>
      <nav aria-label="Tampilan riwayat" className="grid grid-cols-2 gap-x-3 border-b border-border sm:flex sm:flex-wrap sm:gap-x-5">
        {HISTORY_VIEWS.map(key => (
          <Link key={key} href={historyHref(key)} aria-current={key === view ? 'page' : undefined}
            className={`${styles.view} inline-flex min-h-11 items-center justify-self-start border-b-2 px-1.5 text-sm font-bold outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary`}>
            {VIEW_LABEL[key]}
          </Link>
        ))}
      </nav>
      <HistoryList key={historyHref(view, after)} items={page.items} view={view} />
      {(after || page.nextCursor) && (
        <nav aria-label="Halaman riwayat" className="flex flex-wrap items-center justify-end gap-2">
          {after && <Button asChild size="sm" variant="ghost"><Link href={historyHref(view)}>Terbaru</Link></Button>}
          {page.nextCursor && <Button asChild size="sm" variant="secondary">
            <Link href={historyHref(view, page.nextCursor)}>Lebih lama</Link>
          </Button>}
        </nav>
      )}
    </section>
  )
}
