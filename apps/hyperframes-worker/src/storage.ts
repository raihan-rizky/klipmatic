import { S3Client, GetObjectCommand, PutObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3'

export interface ArtifactStorage {
  get(key: string): Promise<Buffer>
  put(key: string, bytes: Uint8Array, mime: string): Promise<void>
  delete(key: string): Promise<void>
}

export function storageFromEnv(): ArtifactStorage {
  for (const name of ['R2_ENDPOINT', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET']) if (!process.env[name]) throw new Error(`Missing ${name}`)
  const client = new S3Client({ region: 'auto', endpoint: process.env.R2_ENDPOINT, forcePathStyle: true, credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID!, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY! }, maxAttempts: 2 })
  const Bucket = process.env.R2_BUCKET!
  return {
    async get(Key) {
      const response = await client.send(new GetObjectCommand({ Bucket, Key }), { abortSignal: AbortSignal.timeout(60_000) })
      if (!response.Body || (response.ContentLength ?? 0) > 110 * 1024 * 1024) throw new Error('Object is missing or exceeds its size limit.')
      const bytes = Buffer.from(await response.Body.transformToByteArray())
      if (bytes.length > 110 * 1024 * 1024) throw new Error('Object exceeds its size limit.')
      return bytes
    },
    async put(Key, Body, ContentType) { await client.send(new PutObjectCommand({ Bucket, Key, Body, ContentType, CacheControl: 'private, max-age=0' }), { abortSignal: AbortSignal.timeout(60_000) }) },
    async delete(Key) { await client.send(new DeleteObjectCommand({ Bucket, Key }), { abortSignal: AbortSignal.timeout(30_000) }) },
  }
}
