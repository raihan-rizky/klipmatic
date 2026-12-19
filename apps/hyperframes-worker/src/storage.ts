import { addAbortSignal, Readable } from 'node:stream'
import { AbortMultipartUploadCommand, S3Client, S3ServiceException, GetObjectCommand, PutObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3'

export interface ArtifactStorage {
  get(key: string, signal?: AbortSignal): Promise<Buffer>
  put(key: string, bytes: Uint8Array, mime: string, signal?: AbortSignal): Promise<void>
  delete(key: string): Promise<void>
}

export type ArtifactCleanupStorage = Pick<ArtifactStorage, 'delete'> & {
  abortMultipart(key: string, uploadId: string): Promise<void>
}

export function storageFromEnv(): ArtifactStorage & ArtifactCleanupStorage {
  for (const name of ['R2_ENDPOINT', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET']) if (!process.env[name]) throw new Error(`Missing ${name}`)
  const client = new S3Client({ region: 'auto', endpoint: process.env.R2_ENDPOINT, forcePathStyle: true, credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID!, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY! }, maxAttempts: 2 })
  const Bucket = process.env.R2_BUCKET!
  function transferSignal(signal?: AbortSignal) {
    const timeout = AbortSignal.timeout(60_000)
    return signal ? AbortSignal.any([signal, timeout]) : timeout
  }
  return {
    async get(Key, signal) {
      const transfer = transferSignal(signal)
      const response = await client.send(new GetObjectCommand({ Bucket, Key }), { abortSignal: transfer })
      if (!(response.Body instanceof Readable)) throw new Error('Object body is missing.')
      const body = response.Body
      const limit = 110 * 1024 * 1024
      if ((response.ContentLength ?? 0) > limit) {
        body.destroy()
        throw new Error('Object exceeds its size limit.')
      }
      addAbortSignal(transfer, body)
      const chunks: Buffer[] = []
      let length = 0
      for await (const chunk of body) {
        length += chunk.length
        if (length > limit) throw new Error('Object exceeds its size limit.')
        chunks.push(chunk)
      }
      return Buffer.concat(chunks, length)
    },
    async put(Key, Body, ContentType, signal) { await client.send(new PutObjectCommand({ Bucket, Key, Body, ContentType, CacheControl: 'private, max-age=0' }), { abortSignal: transferSignal(signal) }) },
    async delete(Key) { await client.send(new DeleteObjectCommand({ Bucket, Key }), { abortSignal: AbortSignal.timeout(30_000) }) },
    async abortMultipart(Key, UploadId) {
      try {
        await client.send(new AbortMultipartUploadCommand({ Bucket, Key, UploadId }), { abortSignal: AbortSignal.timeout(30_000) })
      } catch (error) {
        if (!(error instanceof S3ServiceException) || error.name !== 'NoSuchUpload') throw error
      }
    },
  }
}
