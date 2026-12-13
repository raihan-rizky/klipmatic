import type { EditSpecV3 } from '@klipmatic/engine'

export interface EncodedTimelineExport {
  blob: Blob
  filename: string
  snapshot: EditSpecV3
  requestKey: string
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const data = await response.json().catch(() => null)
  if (!response.ok) throw new Error(data?.error?.message ?? 'Video gagal disimpan.')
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
  await new Promise<void>((resolve, reject) => {
    const upload = new XMLHttpRequest()
    upload.open('PUT', uploadUrl)
    upload.timeout = 180000
    upload.setRequestHeader('Content-Type', 'video/mp4')
    upload.upload.addEventListener('progress', event => { if (event.lengthComputable) progress(event.loaded / event.total) })
    upload.addEventListener('load', () => upload.status >= 200 && upload.status < 300 ? resolve() : reject(new Error('Unggahan MP4 gagal.')))
    upload.addEventListener('error', () => reject(new Error('Koneksi terputus saat mengunggah video.')))
    upload.addEventListener('timeout', () => reject(new Error('Waktu unggah video habis.')))
    upload.addEventListener('abort', () => reject(new Error('Unggahan dibatalkan.')))
    upload.send(exportFile.blob)
  })
  await post(base + '/' + result.exportId + '/complete', {})
}

export function downloadEncodedTimeline(file: EncodedTimelineExport): void {
  const href = URL.createObjectURL(file.blob)
  const link = document.createElement('a')
  link.href = href
  link.download = file.filename
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(href), 30000)
}
