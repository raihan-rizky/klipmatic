'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { ArrowRight, Link2, LoaderCircle } from 'lucide-react'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import styles from './home/home.module.css'

type Submission = { url: string; requestKey: string }
const pendingSource = 'klipmatic:source-after-login'

export function UrlForm() {
  const router = useRouter()
  const [url, setUrl] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [needsLogin, setNeedsLogin] = useState(false)
  const [submission, setSubmission] = useState<Submission | null>(null)
  const inFlight = useRef(false)
  const canRetry = !busy && submission?.url === url.trim()

  useEffect(() => {
    try {
      const source = sessionStorage.getItem(pendingSource)
      if (source) { setUrl(source); sessionStorage.removeItem(pendingSource) }
    } catch { /* The form also works without browser storage. */ }
  }, [])

  function rememberSource() {
    try { sessionStorage.setItem(pendingSource, url.trim()) } catch { /* Storage is optional. */ }
  }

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

      const submitProject = () => fetch('/api/projects', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(attempt),
      })
      let res = await submitProject()
      if (res.status === 401) {
        const begin = () => fetch('/api/generation', { method: 'POST' })
        const session = navigator.locks ? await navigator.locks.request('klipmatic-guest', begin) : await begin()
        if (!session.ok) {
          if (session.status === 403 || session.status === 401) {
            setSubmission(null)
            setNeedsLogin(true)
            setError(session.status === 403 ? 'Akses klip untuk tamu sedang dijeda.' : 'Silakan masuk dulu.')
          } else {
            setError(session.status === 429 ? 'Tunggu sebentar lalu coba lagi.' : 'Sesi tamu belum bisa dimulai. Coba lagi.')
          }
          return
        }
        res = await submitProject()
      }
      const body = await res.json()
      if (!res.ok) {
        const signInRequired = res.status === 401 || (res.status === 403 && body?.error?.code === 'ACTION_PAUSED')
        if (res.status === 400 || signInRequired) setSubmission(null)
        setNeedsLogin(signInRequired)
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
        if (needsLogin) { rememberSource(); router.push('/login') }
        else void send()
      }}
      className={styles.form}
      aria-busy={busy}
    >
      <label htmlFor="url" className="sr-only">
        Link video
      </label>
      <div className={styles.entry}>
        <div className={styles.inputWrap}>
          <Link2 aria-hidden="true" />
          <Input
            id="url"
            type="url"
            value={url}
            onChange={(event) => {
              setUrl(event.target.value)
              setError(null)
              setNeedsLogin(false)
            }}
            placeholder="Tempel link video di sini"
            aria-invalid={error && !needsLogin && !canRetry ? true : undefined}
            required
            disabled={busy}
            aria-describedby={error ? 'source-help source-error' : 'source-help'}
            autoCapitalize="none"
            spellCheck={false}
            className={styles.urlInput}
          />
        </div>
        {needsLogin ? <Button asChild className={styles.submit}>
          <a href="/login" onClick={rememberSource}>Masuk untuk lanjut <ArrowRight aria-hidden="true" /></a>
        </Button> : <Button type="submit" disabled={busy} className={`motion-cta ${styles.submit}`}>
          {busy ? (
            <>
              Mengirim link...
              <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
            </>
          ) : (
            <>
              {canRetry ? 'Coba lagi' : 'Cari klip terbaik'}
              <ArrowRight className="motion-cta-arrow size-4" aria-hidden="true" />
            </>
          )}
        </Button>}
      </div>
      <p id="source-help" className={styles.sourceHelp}>
        <span>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect fill="#ff3737" x="0" y="4" width="24" height="16" rx="5" />
            <path fill="white" d="M10 8.5v7l6-3.5z" />
          </svg>
          YouTube
        </span>
        <span>
          <svg viewBox="0 0 24 24" fill="none" strokeWidth="3.4" aria-hidden="true">
            <path stroke="#25f4ee" d="M9 11a4.5 4.5 0 1 0 3 4V2q1 6 7 6" />
            <path stroke="#fe2c55" d="M11 13a4.5 4.5 0 1 0 3 4V4q1 6 7 6" />
            <path stroke="white" d="M10 12a4.5 4.5 0 1 0 3 4V3q1 6 7 6" />
          </svg>
          TikTok
        </span>
        <span>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path fill="#37b46b" d="M0 15 8 1h8L4 22z" />
            <path fill="#ffd050" d="M8 1h8l8 14-4 7z" />
            <path fill="#528ef6" d="M4 22l4-7h16l-4 7z" />
          </svg>
          Google Drive
        </span>
      </p>
      {error && (
        <Alert id="source-error" tone="danger" role="alert" className="text-left">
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
