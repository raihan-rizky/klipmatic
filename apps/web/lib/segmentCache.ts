'use client'

const CACHE_NAME = 'klipmatic-segments-v1'

async function optionalCacheRead<T>(work: Promise<T>): Promise<T | undefined> {
  let timer: number | undefined
  try {
    return await Promise.race([work.catch(() => undefined), new Promise<undefined>(resolve => { timer = window.setTimeout(resolve, 1500) })])
  } finally { window.clearTimeout(timer) }
}

export async function loadSegmentObjectUrl(
  clipId: string,
  signedUrl: string,
): Promise<string> {
  const cacheKey = new Request(
    `${window.location.origin}/__klipmatic_cache__/segments/${encodeURIComponent(clipId)}`,
  )
  let response: Response | undefined
  let cache: Cache | undefined
  if ('caches' in window) {
    cache = await optionalCacheRead(caches.open(CACHE_NAME))
    if (cache) response = await optionalCacheRead(cache.match(cacheKey))
  }
  const fromCache = Boolean(response)
  if (!response) {
    response = await fetch(signedUrl)
  }
  if (!response.ok) throw new Error('Potongan video tidak tersedia.')
  const blob = await response.blob()
  if (cache && !fromCache) void cache.put(cacheKey, new Response(blob, { headers: { 'Content-Type': blob.type } })).catch(() => {})
  return URL.createObjectURL(blob)
}
