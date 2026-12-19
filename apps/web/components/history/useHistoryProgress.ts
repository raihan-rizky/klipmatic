'use client'

import { useEffect, useState } from 'react'
import { needsProgressRefresh, type AnalysisProgress, type HistoryEntry } from '@/lib/history'

export function useHistoryProgress(items: HistoryEntry[]) {
  const analyses = items.filter(item => item.kind === 'analysis')
  const ids = analyses.map(item => item.id).join(',')
  const activeOnLoad = analyses.some(item => needsProgressRefresh(item.progress))
  const [progress, setProgress] = useState<Map<string, AnalysisProgress>>(new Map())
  const [connection, setConnection] = useState<'live' | 'reconnecting' | 'sign-in'>('live')

  useEffect(() => {
    if (!ids) return
    const query = new URLSearchParams(ids.split(',').map(id => ['project', id]))
    const cancelled = new AbortController()
    let running = false
    let signedOut = false
    let timer: ReturnType<typeof setTimeout> | undefined

    async function refresh() {
      clearTimeout(timer)
      if (running || signedOut || document.hidden || cancelled.signal.aborted) return
      running = true
      let pollAgain = true
      try {
        const response = await fetch('/api/history/progress?' + query, {
          cache: 'no-store',
          signal: AbortSignal.any([cancelled.signal, AbortSignal.timeout(8000)]),
        })
        if (cancelled.signal.aborted) return
        if (response.status === 401) {
          signedOut = true
          setConnection('sign-in')
          return
        }
        if (!response.ok) throw new Error('History progress request failed')
        const body = await response.json() as { progress: AnalysisProgress[] }
        if (cancelled.signal.aborted) return
        setConnection('live')
        setProgress(new Map(body.progress.map(item => [item.projectId, item])))
        pollAgain = body.progress.some(needsProgressRefresh)
      } catch {
        if (!cancelled.signal.aborted) setConnection('reconnecting')
      } finally {
        running = false
        if (pollAgain && !signedOut && !cancelled.signal.aborted && !document.hidden) {
          timer = setTimeout(refresh, 3500)
        }
      }
    }

    if (activeOnLoad) timer = setTimeout(refresh, 3500)
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      cancelled.abort()
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [ids, activeOnLoad])

  return { progress, connection }
}
