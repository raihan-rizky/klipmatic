'use client'

import * as Dialog from '@radix-ui/react-dialog'
import { useCallback, useEffect, useState, type RefObject } from 'react'
import type { SavedVideo } from '@/lib/hyperframes/exports'
import { WorkerAvailability } from '@/components/WorkerAvailability'
import { editorHref } from '@/lib/hyperframes/editorLocation'
import { layerCommand, layerRequest } from './layerEditorClient'
import styles from './layerEditor.module.css'

const statusLabels = { ready: 'MP4 siap', queued: 'Dalam antrean', rendering: 'Merender', failed: 'Render gagal', uploading: 'Menyimpan' }

export default function SavedVideos({ projectId, onClose, returnFocus }: {
  projectId?: string; onClose: () => void; returnFocus: RefObject<HTMLButtonElement | null>
}) {
  const [videos, setVideos] = useState<SavedVideo[] | null>(null)
  const [playing, setPlaying] = useState<string | null>(null)
  const [error, setError] = useState('')
  const root = '/api/hyperframes/projects'
  const refresh = useCallback(async () => {
    try {
      const list = await layerRequest<{ videos: SavedVideo[] }>(projectId ? root + '/' + projectId + '/exports' : root)
      setVideos(list.videos)
      setError('')
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Video gagal dimuat.') }
  }, [projectId])
  useEffect(() => {
    void refresh()
    const timer = window.setInterval(() => void refresh(), 2400)
    return () => window.clearInterval(timer)
  }, [refresh])
  async function open(video: SavedVideo) {
    const base = root + '/' + video.projectId + (video.kind === 'legacy' ? '/revisions/' : '/exports/') + video.id
    try {
      const result = await layerRequest<{ clipId: string }>(base + '/timeline', 'POST', {})
      window.location.assign('/clips/' + result.clipId)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Timeline gagal dibuka.') }
  }
  async function retry(video: SavedVideo) {
    try {
      await layerCommand(root + '/' + video.projectId + '/exports/' + video.id + '/retry', {})
      await refresh()
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Render gagal dijadwalkan.') }
  }
  return <Dialog.Root open onOpenChange={visible => { if (!visible) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className={styles.overlay} />
      <Dialog.Content className={styles.videoDialog} aria-describedby={undefined} onCloseAutoFocus={event => {
        event.preventDefault()
        returnFocus.current?.focus()
      }}>
        <header className={styles.panelTop}><Dialog.Title>Video tersimpan</Dialog.Title><Dialog.Close className={styles.button}>Tutup</Dialog.Close></header>
        {error && <p role="alert" className={styles.error}>{error} <button className={styles.button} type="button" onClick={() => void refresh()}>Muat lagi</button></p>}
        {!videos && !error && <div className={styles.shelfSkeleton} role="status" aria-label="Memuat video" />}
        {videos?.length === 0 && <p className={styles.emptyRows}>Video yang selesai dirender akan muncul di sini.</p>}
        <ul className={styles.videos}>
          {videos?.map(video => <li key={video.id}>
            <div className={styles.panelTop}>
              <div><strong>{video.title}</strong><p>{video.project} · {new Date(video.createdAt).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'medium' })}</p></div>
              <span>{video.workerProgress?.timedOut ? 'Waktu pemrosesan habis.' : statusLabels[video.status]}</span>
            </div>
            {video.status === 'failed' && video.error && <p>{video.error}</p>}
            {video.workerProgress && <WorkerAvailability snapshot={video.workerProgress.availability} />}
            {playing === video.id && video.videoUrl && <video className={styles.savedPlayer} src={video.videoUrl}
              width={video.dimensions?.width ?? 1080} height={video.dimensions?.height ?? 1920} controls playsInline autoPlay />}
            <div className={styles.actions}>
              {video.videoUrl && <button className={styles.button} type="button" onClick={() => setPlaying(playing === video.id ? null : video.id)}>{playing === video.id ? 'Tutup pemutar' : 'Putar'}</button>}
              {video.downloadUrl && <a className={styles.button} href={video.downloadUrl}>Unduh MP4</a>}
              {video.status === 'ready' && <button className={styles.button} type="button" onClick={() => void open(video)}>Buka sebagai klip</button>}
              {(video.status === 'failed' || video.workerProgress?.timedOut) && video.kind === 'layers' && <button className={styles.button} type="button" onClick={() => void retry(video)}>Coba render lagi</button>}
              <a className={styles.button} href={editorHref(video.projectId, video.revisionId)}>Buka project</a>
            </div>
          </li>)}
        </ul>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
