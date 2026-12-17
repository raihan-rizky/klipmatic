import type { EditSpecV3 } from '@klipmatic/engine'

export interface EncodedTimelineExport {
  blob: Blob
  filename: string
  snapshot: EditSpecV3
  requestKey: string
}

async function post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal })
  const data = await response.json().catch(() => null)
  if (!response.ok) throw new Error(data?.error?.message ?? 'The video could not be saved.')
  return data as T
}

export async function saveEncodedTimeline(
  projectId: string, clipId: string, exportFile: EncodedTimelineExport, progress: (value: number) => void,
): Promise<void> {
  const base = '/api/hyperframes/projects/' + projectId + '/exports'
  const hash = await crypto.subtle.digest('SHA-256', await exportFile.blob.arrayBuffer())
  const sha256 = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
  const result = await post<{ exportId: string; uploadUrl: string | null }>(base + '/upload', {
    clipId, snapshot: exportFile.snapshot, requestKey: exportFile.requestKey, bytes: exportFile.blob.size, sha256,
  })
  const uploadUrl = result.uploadUrl
  if (!uploadUrl) return
  await uploadBrowserMp4(uploadUrl, exportFile.blob, { onProgress: progress })
  await post(base + '/' + result.exportId + '/complete', {})
}

export async function uploadBrowserMp4(url: string, file: Blob, options: { signal?: AbortSignal; onProgress?: (fraction: number) => void }) {
  options.signal?.throwIfAborted()
  await new Promise<void>((resolve, reject) => {
    const upload = new XMLHttpRequest()
    upload.open('PUT', url)
    upload.timeout = 180000
    upload.setRequestHeader('Content-Type', 'video/mp4')
    const abort = () => upload.abort()
    const detach = () => options.signal?.removeEventListener('abort', abort)
    options.signal?.addEventListener('abort', abort, { once: true })
    upload.addEventListener('loadend', detach, { once: true })
    upload.upload.addEventListener('progress', event => { if (event.lengthComputable) options.onProgress?.(event.loaded / event.total) })
    upload.addEventListener('load', () => upload.status >= 200 && upload.status < 300 ? resolve() : reject(new Error('The MP4 upload failed.')))
    upload.addEventListener('error', () => reject(new Error('The connection dropped during upload.')))
    upload.addEventListener('timeout', () => reject(new Error('The video upload timed out.')))
    upload.addEventListener('abort', () => reject(options.signal?.reason ?? new Error('Upload canceled.')))
    try { upload.send(file) } catch (error) { detach(); reject(error) }
  })
}

export async function saveBrowserLayerMp4(projectId: string, exportId: string, leaseId: string, file: Blob,
  signal: AbortSignal, onProgress?: (fraction: number) => void, checksum?: string) {
  const root = `/api/hyperframes/projects/${projectId}/exports/${exportId}/browser`
  const sha256 = checksum ?? await mp4Digest(file)
  const { uploadUrl } = await post<{ uploadUrl: string | null }>(root + '/upload', { leaseId, sha256, bytes: file.size }, signal)
  if (uploadUrl) await uploadBrowserMp4(uploadUrl, file, { signal, onProgress })
  return post<{ exportId: string }>(root + '/complete', { leaseId }, signal)
}

export async function mp4Digest(file: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('')
}

export function downloadEncodedTimeline(file: EncodedTimelineExport): void {
  downloadMp4(file.blob, file.filename)
}

export function downloadMp4(file: Blob, filename: string): void {
  const href = URL.createObjectURL(file)
  const link = document.createElement('a')
  link.href = href
  link.download = filename
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(href), 30000)
}
