'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { supabaseBrowser } from '@/lib/supabase/client'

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
    const supabase = supabaseBrowser()
    const interval = window.setInterval(refresh, 3000)
    const channel = supabase
      .channel(`preview-renders:${projectId}`)
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'jobs', filter: `project_id=eq.${projectId}` },
        (event) => {
          if (PREVIEW_JOB_TYPES.has(event.new.type) && ['done', 'failed', 'dead'].includes(event.new.status)) refresh()
        },
      )
      .subscribe()

    return () => {
      window.clearInterval(interval)
      void supabase.removeChannel(channel)
    }
  }, [hasIncompletePreviews, projectId, router])

  return null
}
