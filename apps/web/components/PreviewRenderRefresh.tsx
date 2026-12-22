'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { subscribeWithSession } from '@/lib/supabase/realtime'

const PREVIEW_JOB_TYPES = new Set(['render_previews', 'render_candidate_preview'])

export function PreviewRenderRefresh({
  projectId,
  hasIncompletePreviews,
}: {
  projectId: string
  hasIncompletePreviews: boolean
}) {
  const router = useRouter()

  useEffect(() => {
    if (!hasIncompletePreviews) return
    const refresh = () => {
      if (!document.hidden) router.refresh()
    }
    const interval = window.setInterval(refresh, 3000)
    const unsubscribe = subscribeWithSession(supabase => supabase
      .channel(`preview-renders:${projectId}`)
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'jobs', filter: `project_id=eq.${projectId}` },
        (event) => {
          if (PREVIEW_JOB_TYPES.has(event.new.type) && ['done', 'failed', 'dead'].includes(event.new.status)) refresh()
        },
      )
      .subscribe())

    return () => {
      window.clearInterval(interval)
      unsubscribe()
    }
  }, [hasIncompletePreviews, projectId, router])

  return null
}
