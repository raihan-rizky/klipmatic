import type { EditSpecV3 } from '@klipmatic/engine'
import type { BrowserLayerUploadPlan } from './browserExportTypes'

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
  projectId: string, clipId: string, exportFile: EncodedTimelineExport, progress: (value: number) => void, signal?: AbortSignal,
): Promise<void> {
  const base = '/api/hyperframes/projects/' + projectId + '/exports'
  const sha256 = await mp4Digest(exportFile.blob)
  const plan = await post<BrowserLayerUploadPlan>(base + '/upload', {
    clipId, snapshot: exportFile.snapshot, requestKey: exportFile.requestKey, bytes: exportFile.blob.size, sha256, multipart: true,
  }, signal)
  const root = base + '/' + plan.exportId
  await sendPlannedMp4(plan, exportFile.blob, root, {}, signal, progress)
  await post(root + '/complete', {}, signal)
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

async function sendPlannedMp4({ uploadUrl, multipart }: BrowserLayerUploadPlan, file: Blob, root: string,
  identity: { leaseId?: string }, signal?: AbortSignal, onProgress?: (fraction: number) => void) {
  if (uploadUrl) await uploadBrowserMp4(uploadUrl, file, { signal, onProgress })
  if (multipart) {
    const { partBytes, uploaded } = multipart
    const sent = new Set(uploaded)
    let completedBytes = uploaded.reduce((bytes, part) => bytes + Math.min(file.size - (part - 1) * partBytes, partBytes), 0)
    onProgress?.(completedBytes / file.size)
    for (let partNumber = 1, start = 0; start < file.size; partNumber++, start += partBytes) {
      if (sent.has(partNumber)) continue
      const { uploadUrl: partUrl } = await post<{ uploadUrl: string | null }>(root + '/part', { ...identity, partNumber }, signal)
      if (!partUrl) break
      const part = file.slice(start, start + partBytes, 'video/mp4')
      await uploadBrowserMp4(partUrl, part, { signal, onProgress: fraction => onProgress?.((completedBytes + fraction * part.size) / file.size) })
      completedBytes += part.size
      onProgress?.(completedBytes / file.size)
    }
  }
}

export async function saveBrowserLayerMp4(projectId: string, exportId: string, leaseId: string, file: Blob,
  signal: AbortSignal, onProgress?: (fraction: number) => void, checksum?: string) {
  const root = `/api/hyperframes/projects/${projectId}/exports/${exportId}/browser`
  const sha256 = checksum ?? await mp4Digest(file)
  const plan = await post<BrowserLayerUploadPlan>(root + '/upload', { leaseId, sha256, bytes: file.size, multipart: true }, signal)
  await sendPlannedMp4(plan, file, root, { leaseId }, signal, onProgress)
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
