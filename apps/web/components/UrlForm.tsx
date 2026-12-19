'use client'

import { useRouter } from 'next/navigation'
import { useRef, useState } from 'react'
import { ArrowRight, LoaderCircle } from 'lucide-react'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

type Submission = { url: string; requestKey: string }

export function UrlForm() {
  const router = useRouter()
  const [url, setUrl] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [submission, setSubmission] = useState<Submission | null>(null)
  const inFlight = useRef(false)
  const canRetry = !busy && submission?.url === url.trim()

  async function send(startNew = false) {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError(null)
    try {
      const submittedUrl = url.trim()
      const attempt = !startNew && submission?.url === submittedUrl
        ? submission
        : { url: submittedUrl, requestKey: crypto.randomUUID() }
      setSubmission(attempt)

      const res = await fetch('/api/projects', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(attempt),
      })
      const body = await res.json()
      if (!res.ok) {
        if (res.status === 400) setSubmission(null)
        const message = body?.error?.message
        setError(typeof message === 'string' ? message : 'Terjadi kesalahan.')
        return
      }
      const { projectId, jobId } = body
      if (typeof projectId !== 'string' || !projectId || typeof jobId !== 'string' || !jobId) {
        throw new Error('Incomplete project submission response.')
      }
      router.push(`/projects/${projectId}?job=${jobId}`)
      setSubmission(null)
    } catch {
      setError('Pengiriman belum dapat dikonfirmasi. Coba lagi untuk melanjutkan pengiriman yang sama.')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        void send()
      }}
      className="flex flex-col gap-3"
    >
      <label htmlFor="url" className="text-xs font-black uppercase text-muted">
        Link video
      </label>
      <div className="flex flex-col gap-2">
        <Input
          id="url"
          type="url"
          value={url}
          onChange={(event) => {
            setUrl(event.target.value)
            setError(null)
          }}
          placeholder="https://youtube.com/watch?v=..."
          required
          disabled={busy}
          className="min-h-14 flex-1 border-border bg-background px-4 text-base focus-visible:border-primary"
        />
        <Button type="submit" disabled={busy} className="motion-cta min-h-14 w-full justify-between px-4">
          {busy ? (
            <>
              Menganalisis video...
              <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
            </>
          ) : (
            <>
              {canRetry ? 'Coba lagi' : 'Cari klip terbaik'}
              <ArrowRight className="motion-cta-arrow size-4" aria-hidden="true" />
            </>
          )}
        </Button>
      </div>
      {error && (
        <Alert tone="danger" role="alert" className="text-left">
          {error}
        </Alert>
      )}
      {canRetry && (
        <Button type="button" variant="ghost" onClick={() => void send(true)}>
          Mulai analisis baru
        </Button>
      )}
    </form>
  )
}
