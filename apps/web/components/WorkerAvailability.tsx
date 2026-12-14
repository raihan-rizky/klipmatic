'use client'

import { useEffect, useState } from 'react'
import { cn } from '@/lib/utils'
import type { WorkerAvailabilitySnapshot } from '@/lib/workerJobs'

export function WorkerAvailability({ snapshot, className }: {
  snapshot?: WorkerAvailabilitySnapshot | null
  className?: string
}) {
  const observedAt = snapshot?.observedAt
  const [expired, setExpired] = useState<string | null>(null)
  useEffect(() => {
    if (!observedAt) return
    const timer = window.setTimeout(() => setExpired(observedAt), 30_000)
    return () => window.clearTimeout(timer)
  }, [observedAt])

  let label = 'Ketersediaan worker belum diketahui'
  if (snapshot && observedAt && expired !== observedAt && snapshot.available !== null) {
    label = `${snapshot.available} slot worker tersedia`
    if (snapshot.state === 'busy') label += ' · Semua slot terpakai'
    if (snapshot.state === 'unavailable') label += ' · Worker tahap ini belum siap'
  }
  return <p className={cn('text-xs text-muted', className)}>{label}</p>
}
