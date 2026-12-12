'use client'

import { useEffect, useId, useRef, useState } from 'react'
import type { HyperframeRevisionDto } from '@/lib/hyperframes/types'
import { readPreviewStatus, type PreviewStatus } from '../../../../packages/hyperframes/src/previewMessages'
import styles from './hyperframes.module.css'

export function SourcePreview({ projectId, revision }: { projectId: string; revision: HyperframeRevisionDto }) {
  const [access, setAccess] = useState<{ url: string; nonce: string; expires: number } | null>(null)
  const [status, setStatus] = useState<PreviewStatus | null>(null)
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [expired, setExpired] = useState(false)
  const iframe = useRef<HTMLIFrameElement>(null)
  const seekId = useId()
  const output = revision.input.output

  useEffect(() => {
    if (!access) return
    let ready = false
    const receive = (event: MessageEvent) => {
      const next = readPreviewStatus(event, iframe.current?.contentWindow ?? null, access.nonce)
      if (next) { ready = next.ready; setStatus(next); if (ready) setMessage(null) }
    }
    const timer = setTimeout(() => { setExpired(true); iframe.current?.contentWindow?.postMessage({ type: 'hf:pause', nonce: access.nonce }, '*') }, Math.max(0, access.expires - Date.now()))
    const readyTimer = setTimeout(() => { if (!ready) setMessage('Jika preview belum muncul, muat ulang atau tunggu MP4 selesai.') }, 30000)
    window.addEventListener('message', receive)
    return () => { clearTimeout(timer); clearTimeout(readyTimer); window.removeEventListener('message', receive) }
  }, [access])

  async function load() {
    setLoading(true)
    setMessage(null)
    try {
      const response = await fetch(`/api/hyperframes/projects/${projectId}/revisions/${revision.id}/preview`, { cache: 'no-store' })
      const next = await response.json()
      if (!response.ok) throw new Error(next.error?.message ?? 'Preview animasi belum tersedia.')
      if (!next) { setMessage('Preview tersedia setelah MP4 selesai dirender.'); return }
      setAccess(next)
      setStatus(null)
      setExpired(false)
    } catch (cause) { setMessage(cause instanceof Error ? cause.message : 'Preview gagal dimuat.') }
    finally { setLoading(false) }
  }
  const send = (type: 'hf:play' | 'hf:pause' | 'hf:seek', time?: number) => {
    if (access) iframe.current?.contentWindow?.postMessage({ type, nonce: access.nonce, time }, '*')
  }

  return <div className={styles.sourcePreview}>
    {access && !expired ? <iframe ref={iframe} src={access.url} title={`Preview animasi v${revision.number}`} sandbox="allow-scripts" referrerPolicy="no-referrer" width={output.width} height={output.height} style={{ aspectRatio: output.width / output.height }} /> : revision.posterUrl && <img src={revision.posterUrl} width={output.width} height={output.height} alt={`Cuplikan animasi versi ${revision.number}`} />}
    {access && !expired && <div className={styles.sourceControls}><button type="button" className={styles.secondary} disabled={!status?.ready} onClick={() => send(status?.playing ? 'hf:pause' : 'hf:play')}>{status?.playing ? 'Jeda animasi' : 'Putar animasi'}</button><label htmlFor={seekId}>Posisi animasi: {(status?.currentTime ?? 0).toFixed(1)} detik</label><input id={seekId} type="range" min={0} max={output.duration} step={1 / 30} value={status?.currentTime ?? 0} disabled={!status?.ready} onChange={event => send('hf:seek', Number(event.target.value))} /></div>}
    {(!access || expired || message) && <button type="button" className={styles.secondary} disabled={loading} onClick={() => void load()}>{loading ? 'Memuat animasi' : access ? 'Muat ulang preview' : 'Putar preview animasi'}</button>}
    {(message || expired) && <p role="status" className={styles.muted}>{expired ? 'Akses preview berakhir. Muat ulang untuk melanjutkan.' : message}</p>}
  </div>
}
