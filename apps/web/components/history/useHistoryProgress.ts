'use client'

import { useEffect, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { needsProgressRefresh, type AnalysisProgress, type HistoryEntry } from '@/lib/history'

const POLL_INTERVAL_MS = 3500

export function useHistoryProgress(items: HistoryEntry[]) {
  const router = useRouter()
  const hasWorkingEditor = items.some(item => item.kind === 'editor' && item.status === 'working')
  const [refreshingPage, startTransition] = useTransition()
  const analyses = items.filter(item => item.kind === 'analysis')
  const ids = analyses.map(item => item.id).join(',')
  const activeOnLoad = analyses.some(item => needsProgressRefresh(item.progress))
  const [progress, setProgress] = useState<Map<string, AnalysisProgress>>(new Map())
  const [connection, setConnection] = useState<'live' | 'reconnecting' | 'sign-in'>('live')

  useEffect(() => {
    if (!hasWorkingEditor || refreshingPage) return
    const refresh = () => {
      if (!document.hidden) startTransition(() => router.refresh())
    }
    const timer = window.setInterval(refresh, POLL_INTERVAL_MS)
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [hasWorkingEditor, refreshingPage, router, startTransition])

  useEffect(() => {
    if (hasWorkingEditor) {
      setProgress(previous => previous.size ? new Map() : previous)
      setConnection('live')
      return
    }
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
          timer = setTimeout(refresh, POLL_INTERVAL_MS)
        }
      }
    }

    if (activeOnLoad) timer = setTimeout(refresh, POLL_INTERVAL_MS)
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      cancelled.abort()
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [ids, activeOnLoad, hasWorkingEditor])

  return { progress, connection }
}
