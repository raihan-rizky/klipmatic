import { randomUUID } from 'node:crypto'
import type { TransactionSql } from 'postgres'
import {
  abortR2MultipartVideo, completeR2UploadParts, listR2UploadParts, signedR2Put,
  signedR2UploadPart, stagedR2VideoExists, startR2MultipartVideo, type R2UploadPart,
} from '../r2'
import { BROWSER_LAYER_MULTIPART_THRESHOLD, BROWSER_LAYER_PART_BYTES, type BrowserLayerUploadPlan } from './browserExportTypes'
import { HyperframeError } from './errors'

interface Mp4Staging {
  key: string
  uploadId: string | null
  partBytes: number
}

export const incompleteMp4Upload = () => new HyperframeError(
  'EXPORT_UPLOAD_INCOMPLETE', 'The MP4 upload is incomplete. Resume the save to send the missing parts.', 409,
)

export async function refreshMp4Staging(tx: TransactionSql, key: string): Promise<Mp4Staging | undefined> {
  const [row] = await tx`update hyperframe_artifact_gc set delete_after = now() + interval '24 hours'
    where object_key = ${key} returning multipart_upload_id, multipart_part_bytes`
  return row && {
    key,
    uploadId: row.multipart_upload_id ? String(row.multipart_upload_id) : null,
    partBytes: Number(row.multipart_part_bytes),
  }
}

export async function createMp4Staging(
  tx: TransactionSql, userId: string, projectId: string, exportId: string, bytes: number, multipart: boolean,
): Promise<Mp4Staging> {
  const key = `hyperframes/${userId}/${projectId}/staging/${exportId}-${randomUUID()}.mp4`
  const partBytes = multipart && bytes >= BROWSER_LAYER_MULTIPART_THRESHOLD ? BROWSER_LAYER_PART_BYTES : 0
  const uploadId = partBytes ? await startR2MultipartVideo(key) : null
  try {
    await tx`insert into hyperframe_artifact_gc (object_key, project_id, delete_after, multipart_upload_id, multipart_part_bytes)
      values (${key}, ${projectId}, now() + interval '24 hours', ${uploadId}, ${partBytes || null})`
  } catch (error) {
    if (uploadId) await abortR2MultipartVideo(key, uploadId).catch(() => {})
    throw error
  }
  return { key, uploadId, partBytes }
}

function partSize(total: number, partBytes: number, partNumber: number) {
  if (!Number.isSafeInteger(partNumber) || partNumber < 1) return 0
  return Math.max(0, Math.min(partBytes, total - (partNumber - 1) * partBytes))
}

function matchingParts(parts: R2UploadPart[], total: number, partBytes: number) {
  const present = new Map<number, R2UploadPart>()
  for (const part of parts) {
    const size = partSize(total, partBytes, part.partNumber)
    if (size && part.bytes === size) present.set(part.partNumber, part)
  }
  return [...present.values()].sort((left, right) => left.partNumber - right.partNumber)
}

export async function planMp4Upload(staging: Mp4Staging, exportId: string, bytes: number): Promise<BrowserLayerUploadPlan | undefined> {
  const { key, uploadId, partBytes } = staging
  if (!uploadId) return { exportId, uploadUrl: await signedR2Put(key, 'video/mp4', 900, bytes) }
  const parts = await listR2UploadParts(key, uploadId)
  if (parts) return { exportId, uploadUrl: null, multipart: { partBytes, uploaded: matchingParts(parts, bytes, partBytes).map(part => part.partNumber) } }
  if (await stagedR2VideoExists(key)) return { exportId, uploadUrl: null }
}

export async function planNewMp4Upload(staging: Mp4Staging, exportId: string, bytes: number): Promise<BrowserLayerUploadPlan> {
  return staging.uploadId
    ? { exportId, uploadUrl: null, multipart: { partBytes: staging.partBytes, uploaded: [] } }
    : { exportId, uploadUrl: await signedR2Put(staging.key, 'video/mp4', 900, bytes) }
}

export async function signMp4Part(staging: Mp4Staging | undefined, bytes: number, partNumber: unknown) {
  if (!staging?.uploadId) throw incompleteMp4Upload()
  const size = typeof partNumber === 'number' ? partSize(bytes, staging.partBytes, partNumber) : 0
  if (!size || typeof partNumber !== 'number') throw new HyperframeError('INVALID_EXPORT', 'Invalid MP4 part number.')
  return { uploadUrl: await signedR2UploadPart(staging.key, staging.uploadId, partNumber, size) }
}

export async function completeMp4Parts(staging: Mp4Staging, bytes: number) {
  const { key, uploadId, partBytes } = staging
  if (!uploadId) return
  const parts = await listR2UploadParts(key, uploadId)
  if (!parts) return
  const complete = matchingParts(parts, bytes, partBytes)
  if (complete.length !== Math.ceil(bytes / partBytes)) throw incompleteMp4Upload()
  await completeR2UploadParts(key, uploadId, complete)
}
