'use client'

import { useState } from 'react'
import { ArrowRight, LoaderCircle } from 'lucide-react'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { createPreviewClip } from '@/lib/candidatePreviewClient'
import { editorClipHref } from '@/lib/hyperframes/editorLocation'

export function CreateClipButton({ candidateId, resumeClipId, compact = false }: {
  candidateId: string; resumeClipId?: string; compact?: boolean
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function create() {
    setBusy(true)
    setError(null)
    try {
      const { clipId } = await createPreviewClip(candidateId, undefined, resumeClipId)
      window.location.assign(editorClipHref(clipId))
    } catch (cause) {
      setBusy(false)
      setError(cause instanceof Error ? cause.message : 'Editor belum bisa dibuka.')
    }
  }

  return (
    <div className="min-w-0 space-y-2">
      <Button type="button" onClick={create} disabled={busy} className={compact ? undefined : 'w-full'}
        size={compact ? 'sm' : 'default'} variant={compact ? 'secondary' : 'primary'}>
        {busy ? (
          <>
            <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
            Menyiapkan editor…
          </>
        ) : (
          <>
            {resumeClipId ? 'Lanjutkan edit' : 'Edit klip'}
            {!compact && <ArrowRight className="size-4" aria-hidden="true" />}
          </>
        )}
      </Button>
      {error && (
        <Alert tone="danger" role="alert">
          {error}
        </Alert>
      )}
    </div>
  )
}
