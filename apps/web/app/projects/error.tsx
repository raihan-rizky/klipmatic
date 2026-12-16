'use client'

import { StatePanel } from '@/components/StatePanel'
import { Button } from '@/components/ui/button'

export default function HistoryError({ reset }: { reset: () => void }) {
  return <StatePanel tone="danger" title="Riwayat belum bisa dimuat" description="Coba muat kembali riwayat akunmu."
    action={<Button type="button" onClick={reset}>Coba lagi</Button>} />
}
