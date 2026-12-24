import { signedR2Get } from './r2'

export interface MediaObject { key: string; bytes: number; mimeType: string }

export class MediaObjectMissingError extends Error {}

function parseRange(value: string, size: number): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(value)
  if (!match || (!match[1] && !match[2]) || size < 1) return null
  const first = match[1] ? Number(match[1]) : null
  const last = match[2] ? Number(match[2]) : null
  if ((first !== null && !Number.isSafeInteger(first)) || (last !== null && !Number.isSafeInteger(last))) return null
  if (first === null) return last && last > 0 ? { start: Math.max(0, size - last), end: size - 1 } : null
  if (first >= size || (last !== null && last < first)) return null
  return { start: first, end: Math.min(last ?? size - 1, size - 1) }
}

export async function deliverMedia(request: Request, object: MediaObject, filename?: string): Promise<Response> {
  const headers = new Headers({
    'accept-ranges': 'bytes', 'content-type': object.mimeType,
    'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff',
    'content-length': String(object.bytes),
  })
  if (filename) headers.set('content-disposition', `attachment; filename="${filename.replace(/[^a-zA-Z0-9_.-]/g, '_')}"`)
  // Without a known validator, If-Range requests receive the entire current object.
  const rangeHeader = request.headers.has('if-range') ? null : request.headers.get('range')
  const range = rangeHeader ? parseRange(rangeHeader, object.bytes) : null
  if (rangeHeader && !range) {
    headers.set('content-range', `bytes */${object.bytes}`)
    headers.set('content-length', '0')
    return new Response(null, { status: 416, headers })
  }
  if (range) {
    headers.set('content-range', `bytes ${range.start}-${range.end}/${object.bytes}`)
    headers.set('content-length', String(range.end - range.start + 1))
  }
  if (request.method === 'HEAD') return new Response(null, { status: range ? 206 : 200, headers })
  const upstream = await fetch(await signedR2Get(object.key), {
    cache: 'no-store', signal: request.signal,
    headers: range ? { Range: `bytes=${range.start}-${range.end}` } : {},
  })
  if (upstream.status === 404) {
    await upstream.body?.cancel()
    throw new MediaObjectMissingError('Stored media is missing.')
  }
  if (!upstream.ok || !upstream.body) throw new Error('Stored media could not be read.')
  if (range && (upstream.status !== 206 || upstream.headers.get('content-range') !== headers.get('content-range'))) {
    await upstream.body.cancel()
    throw new Error('Storage returned an invalid byte range.')
  }
  return new Response(upstream.body, { status: range ? 206 : 200, headers })
}
