import { createHash } from 'node:crypto'
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CopyObjectCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListPartsCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
  UploadPartCommand,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'

function client(publicEndpoint = false): S3Client {
  return new S3Client({
    region: 'auto',
    endpoint: publicEndpoint
      ? process.env.R2_PUBLIC_ENDPOINT || process.env.R2_ENDPOINT
      : process.env.R2_ENDPOINT,
    forcePathStyle: true,
    credentials: {
      accessKeyId: process.env.R2_ACCESS_KEY_ID!,
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
    },
  })
}

function command(key: string): GetObjectCommand {
  return new GetObjectCommand({ Bucket: process.env.R2_BUCKET!, Key: key })
}

export async function signedR2Get(key: string, expiresIn = 3600): Promise<string> {
  return getSignedUrl(client(), command(key), { expiresIn })
}

export async function signedR2Put(
  key: string,
  contentType: string,
  expiresIn = 900,
  expectedBytes?: number,
): Promise<string> {
  return getSignedUrl(
    client(true),
    new PutObjectCommand({
      Bucket: process.env.R2_BUCKET!,
      Key: key,
      ContentType: contentType,
      ContentLength: expectedBytes,
    }),
    { expiresIn },
  )
}

export interface R2UploadPart { partNumber: number; bytes: number; etag: string }

export async function abortR2MultipartVideo(key: string, uploadId: string): Promise<void> {
  await client().send(new AbortMultipartUploadCommand({ Bucket: process.env.R2_BUCKET!, Key: key, UploadId: uploadId }),
    { abortSignal: AbortSignal.timeout(15_000) })
}

export async function startR2MultipartVideo(key: string): Promise<string> {
  const result = await client().send(new CreateMultipartUploadCommand({
    Bucket: process.env.R2_BUCKET!, Key: key, ContentType: 'video/mp4',
  }), { abortSignal: AbortSignal.timeout(15_000) })
  if (!result.UploadId) throw new Error('Storage did not return an upload ID.')
  return result.UploadId
}

export async function signedR2UploadPart(key: string, uploadId: string, partNumber: number, bytes: number): Promise<string> {
  return getSignedUrl(client(true), new UploadPartCommand({
    Bucket: process.env.R2_BUCKET!, Key: key, UploadId: uploadId, PartNumber: partNumber, ContentLength: bytes,
  }), { expiresIn: 300 })
}

export async function listR2UploadParts(key: string, uploadId: string): Promise<R2UploadPart[] | null> {
  const storage = client()
  const signal = AbortSignal.timeout(15_000)
  const parts: R2UploadPart[] = []
  let marker: string | undefined
  try {
    do {
      const response = await storage.send(new ListPartsCommand({
        Bucket: process.env.R2_BUCKET!, Key: key, UploadId: uploadId, PartNumberMarker: marker,
      }), { abortSignal: signal })
      for (const part of response.Parts ?? []) {
        if (part.PartNumber && part.Size !== undefined && part.ETag) {
          parts.push({ partNumber: part.PartNumber, bytes: part.Size, etag: part.ETag })
        }
      }
      if (!response.IsTruncated) break
      if (!response.NextPartNumberMarker || response.NextPartNumberMarker === marker) throw new Error('Storage did not return the next part marker.')
      marker = response.NextPartNumberMarker
    } while (marker)
  } catch (error) {
    if (error instanceof S3ServiceException && error.name === 'NoSuchUpload') return null
    throw error
  }
  return parts
}

export async function completeR2UploadParts(key: string, uploadId: string, parts: R2UploadPart[]): Promise<void> {
  try {
    await client().send(new CompleteMultipartUploadCommand({
      Bucket: process.env.R2_BUCKET!, Key: key, UploadId: uploadId,
      MultipartUpload: { Parts: parts.map(part => ({ PartNumber: part.partNumber, ETag: part.etag })) },
    }), { abortSignal: AbortSignal.timeout(30_000) })
  } catch (error) {
    // A concurrent completion may have succeeded. The caller verifies the assembled object.
    if (!(error instanceof S3ServiceException) || error.name !== 'NoSuchUpload') throw error
  }
}

export async function headR2Object(
  key: string,
): Promise<{ bytes: number; contentType: string | null }> {
  const response = await client().send(
    new HeadObjectCommand({ Bucket: process.env.R2_BUCKET!, Key: key }),
  )
  return {
    bytes: Number(response.ContentLength ?? 0),
    contentType: response.ContentType ?? null,
  }
}

export async function stagedR2VideoExists(key: string): Promise<boolean> {
  try {
    await client().send(new HeadObjectCommand({ Bucket: process.env.R2_BUCKET!, Key: key }),
      { abortSignal: AbortSignal.timeout(15_000) })
    return true
  } catch (error) {
    if (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404) return false
    throw error
  }
}

export async function deleteR2Object(key: string): Promise<void> {
  await client().send(
    new DeleteObjectCommand({ Bucket: process.env.R2_BUCKET!, Key: key }),
  )
}

export async function readR2Bytes(key: string, limit: number): Promise<Buffer> {
  const result = await client().send(command(key))
  if (!result.Body || !result.ContentLength || result.ContentLength > limit) {
    await result.Body?.transformToWebStream().cancel()
    throw new Error('Ukuran file tidak valid.')
  }
  const reader = result.Body.transformToWebStream().getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    size += value.length
    if (size > limit) {
      await reader.cancel()
      throw new Error('Ukuran file melebihi batas.')
    }
    chunks.push(value)
  }
  if (size !== result.ContentLength) throw new Error('File belum lengkap.')
  return Buffer.concat(chunks)
}

export async function putPrivateR2Bytes(key: string, bytes: Buffer, mimeType: string): Promise<void> {
  await client().send(new PutObjectCommand({
    Bucket: process.env.R2_BUCKET!, Key: key, Body: bytes, ContentType: mimeType, CacheControl: 'private, max-age=0',
  }))
}

export class R2UploadIntegrityError extends Error {}

export async function inspectR2Upload(key: string, expectedBytes: number) {
  const result = await client().send(command(key))
  if (!result.Body || result.ContentLength !== expectedBytes || !result.ETag || result.ContentType !== 'video/mp4') {
    await result.Body?.transformToWebStream().cancel()
    throw new R2UploadIntegrityError('Ukuran atau format unggahan tidak cocok.')
  }
  const reader = result.Body.transformToWebStream().getReader()
  const hash = createHash('sha256')
  let size = 0
  let header = Buffer.alloc(0)
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    size += value.length
    if (size > expectedBytes) {
      await reader.cancel()
      throw new R2UploadIntegrityError('Ukuran unggahan melebihi batas.')
    }
    if (header.length < 12) header = Buffer.concat([header, Buffer.from(value.subarray(0, 12 - header.length))])
    hash.update(value)
  }
  if (size !== expectedBytes || header.toString('ascii', 4, 8) !== 'ftyp') throw new R2UploadIntegrityError('Video MP4 belum lengkap.')
  return { etag: result.ETag, digest: hash.digest('hex') }
}

export async function publishR2Video(staging: string, key: string, etag: string): Promise<void> {
  const source = [process.env.R2_BUCKET!, ...staging.split('/')].map(encodeURIComponent).join('/')
  await client().send(new CopyObjectCommand({
    Bucket: process.env.R2_BUCKET!, Key: key, CopySource: source, CopySourceIfMatch: etag,
    MetadataDirective: 'REPLACE', ContentType: 'video/mp4', CacheControl: 'private, max-age=0',
  }))
}

export async function readR2Json<T>(key: string): Promise<T> {
  const response = await client().send(command(key))
  if (!response.Body) throw new Error(`Objek R2 ${key} tidak mempunyai body`)
  return JSON.parse(await response.Body.transformToString()) as T
}

export async function readR2JsonIfExists<T>(key: string): Promise<T | null> {
  const s3 = client()
  try {
    await s3.send(new HeadObjectCommand({ Bucket: process.env.R2_BUCKET!, Key: key }))
  } catch (error) {
    if (
      error instanceof S3ServiceException &&
      (error.name === 'NotFound' || error.$metadata.httpStatusCode === 404)
    ) {
      return null
    }
    throw error
  }
  const response = await s3.send(command(key))
  if (!response.Body) return null
  return JSON.parse(await response.Body.transformToString()) as T
}
