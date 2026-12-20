'use client'
import { useBalance } from './Allowance'

import * as Dialog from '@radix-ui/react-dialog'
import { useCallback, useEffect, useState, type RefObject } from 'react'
import type { SavedVideo } from '@/lib/hyperframes/exports'
import { WorkerAvailability } from '@/components/WorkerAvailability'
import { editorHref } from '@/lib/hyperframes/editorLocation'
import { layerCommand, layerRequest } from './layerEditorClient'
import styles from './layerEditor.module.css'

const statusLabels = { ready: 'MP4 ready', queued: 'Queued', rendering: 'Rendering', failed: 'Render failed', uploading: 'Saving' }

export default function SavedVideos({ projectId, onClose, returnFocus }: {
  projectId?: string; onClose: () => void; returnFocus: RefObject<HTMLButtonElement | null>
}) {
  const [videos, setVideos] = useState<SavedVideo[] | null>(null)
  const tier = useBalance().balance?.tier
  const [playing, setPlaying] = useState<string | null>(null)
  const [error, setError] = useState('')
  const root = '/api/hyperframes/projects'
  const refresh = useCallback(async () => {
    try {
      const list = await layerRequest<{ videos: SavedVideo[] }>(projectId ? root + '/' + projectId + '/exports' : root)
      setVideos(list.videos)
      setError('')
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Videos could not be loaded.') }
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
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'The timeline could not be opened.') }
  }
  async function retry(video: SavedVideo) {
    try {
      await layerCommand(root + '/' + video.projectId + '/exports/' + video.id + '/retry', {})
      await refresh()
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'The render could not be queued.') }
  }
  return <Dialog.Root open onOpenChange={visible => { if (!visible) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className={styles.overlay} />
      <Dialog.Content className={styles.videoDialog} aria-describedby={undefined} onCloseAutoFocus={event => {
        event.preventDefault()
        returnFocus.current?.focus()
      }}>
        <header className={styles.panelTop}><Dialog.Title>Saved videos</Dialog.Title><Dialog.Close className={styles.button}>Close</Dialog.Close></header>
        {error && <p role="alert" className={styles.error}>{error} <button className={styles.button} type="button" onClick={() => void refresh()}>Retry</button></p>}
        {!videos && !error && <div className={styles.shelfSkeleton} role="status" aria-label="Loading videos" />}
        {videos?.length === 0 && <p className={styles.emptyRows}>Completed renders appear here.</p>}
        <ul className={styles.videos}>
          {videos?.map(video => <li key={video.id}>
            <div className={styles.panelTop}>
              <div><strong>{video.title}</strong><p>{video.project} · {new Date(video.createdAt).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'medium' })}</p></div>
              <span>{video.workerProgress?.timedOut ? 'Processing timed out' : statusLabels[video.status]}</span>
            </div>
            {video.status === 'failed' && video.error && <p>{video.error}</p>}
            {video.workerProgress && <WorkerAvailability snapshot={video.workerProgress.availability} />}
            {playing === video.id && video.videoUrl && <video className={styles.savedPlayer} src={video.videoUrl}
              width={video.dimensions?.width ?? 1080} height={video.dimensions?.height ?? 1920} controls playsInline autoPlay />}
            <div className={styles.actions}>
              {tier?.preview !== false && video.videoUrl && <button className={styles.button} type="button" onClick={() => setPlaying(playing === video.id ? null : video.id)}>{playing === video.id ? 'Close player' : 'Play'}</button>}
              {tier?.download !== false && video.downloadUrl && <a className={styles.button} href={video.downloadUrl}>Download MP4</a>}
              {tier?.manual !== false && video.status === 'ready' && <button className={styles.button} type="button" onClick={() => void open(video)}>Open as clip</button>}
              {video.kind === 'layers' && video.browserState === 'retryable' &&
                <a className={styles.button} href={editorHref(video.projectId, video.revisionId, video.id)}>Open render attempt</a>}
              {!video.browserState && (video.status === 'failed' || video.workerProgress?.timedOut) && video.kind === 'layers' && <button className={styles.button} type="button" onClick={() => void retry(video)}>Retry render</button>}
              <a className={styles.button} href={editorHref(video.projectId, video.revisionId)}>Open project</a>
            </div>
          </li>)}
        </ul>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
