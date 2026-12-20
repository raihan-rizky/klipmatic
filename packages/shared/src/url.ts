import type { ErrorCode } from './errorCodes'

export type SourceKind = 'youtube' | 'tiktok' | 'gdrive' | 'other'

export interface NormalizedSource {
  kind: SourceKind
  externalId: string
  /**
   * Dugaan awal berdasarkan bentuk URL. Nilai final ditetapkan handler ingest
   * dari metadata yt-dlp (`availability`). Lihat Task 10.
   */
  provisionalPublic: boolean
  urlOriginal: string
}

export class UnsupportedUrlError extends Error {
  readonly code: ErrorCode = 'SOURCE_UNSUPPORTED'
  constructor(raw: string) {
    super(`URL tidak dikenali: ${raw}`)
    this.name = 'UnsupportedUrlError'
  }
}

const YT_ID = /^[A-Za-z0-9_-]{11}$/
const GDRIVE_ID = /^[A-Za-z0-9_-]{20,}$/

// Mobile share sheets often include a title and a link on separate lines.
export function extractSourceLink(raw: string): string {
  const text = raw.trim()
  const links = text.match(/(?:^|[\s(<"'“\[])(?:https?:\/\/|(?:[\w-]+\.)+[a-z]{2,}\/)[^\s<>"“”]+/gi)
  if (links?.length !== 1) return text
  return links[0]!.replace(/^[\s(<"'“\[]/, '').replace(/[.,!;:)'’\]}。！，]+$/, '')
}

function parseUrl(raw: string): URL | null {
  const trimmed = raw.trim()
  if (!trimmed || /[\s\\\x00-\x1f]/.test(trimmed) || trimmed.startsWith('/')) return null
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  if (/^https?:\/\/.*https?:\/\//i.test(withScheme)) return null
  try {
    const u = new URL(withScheme)
    if (u.username || u.password || u.port) return null
    return u
  } catch {
    return null
  }
}

function youtubeId(u: URL): string | null {
  const host = u.hostname.replace(/^www\.|^m\./, '')
  if (host === 'youtu.be') {
    return u.pathname.slice(1).split('/')[0] ?? null
  }
  if (host !== 'youtube.com' && host !== 'music.youtube.com') return null
  const v = u.searchParams.get('v')
  if (v) return v
  const segments = u.pathname.split('/').filter(Boolean)
  if (segments.length >= 2 && ['shorts', 'live', 'embed', 'v'].includes(segments[0]!)) {
    return segments[1]!
  }
  return null
}

function tiktokSource(u: URL): NormalizedSource | null {
  const host = u.hostname
  const shortHost = host === 'vm.tiktok.com' || host === 'vt.tiktok.com'
  if (!shortHost && !['www.tiktok.com', 'tiktok.com', 'm.tiktok.com'].includes(host)) return null
  const short = shortHost ? /^\/([\w-]{4,64})\/?$/.exec(u.pathname) : /^\/t\/([\w-]{4,64})\/?$/.exec(u.pathname)
  if (short) {
    const prefix = shortHost ? host : 'www.tiktok.com/t'
    const path = prefix + '/' + short[1]
    return {
      kind: 'tiktok',
      externalId: 'short:' + path,
      provisionalPublic: false,
      urlOriginal: 'https://' + path + '/',
    }
  }
  if (shortHost) return null
  const video = /^\/(?:(@[\w.-]+)\/video|share\/video|video|v|embed(?:\/v2)?|player\/v1)\/(\d{6,25})(?:\.html)?\/?$/.exec(u.pathname)
  if (!video) return null
  const externalId = video[2]!
  const path = (video[1] ?? 'share') + '/video/' + externalId
  return { kind: 'tiktok', externalId, provisionalPublic: true, urlOriginal: 'https://www.tiktok.com/' + path }
}

// The database's 'other' kind shares one uniqueness constraint across providers.
function otherSource(provider: string, id: string, urlOriginal: string): NormalizedSource {
  return { kind: 'other', externalId: provider + ':' + id, provisionalPublic: false, urlOriginal }
}

function socialVideo(u: URL): NormalizedSource | null {
  const host = u.hostname
  if (['instagram.com', 'www.instagram.com', 'm.instagram.com'].includes(host)) {
    const post = /^\/(?:[\w.]+\/)?(reels?|p|tv)\/([\w-]{3,64})\/?$/.exec(u.pathname)
    if (!post || u.pathname.startsWith('/share/') || post[2] === 'audio') return null
    const type = post[1] === 'reels' ? 'reel' : post[1]
    return otherSource('instagram', post[2]!, 'https://www.instagram.com/' + type + '/' + post[2] + '/')
  }
  if (['facebook.com', 'www.facebook.com', 'm.facebook.com', 'fb.watch'].includes(host)) {
    const short = host === 'fb.watch'
      ? /^\/([\w-]{4,64})\/?$/.exec(u.pathname)
      : /^\/(share\/[rv]\/[\w-]{4,64})\/?$/.exec(u.pathname)
    if (short) {
      const path = (host === 'fb.watch' ? 'fb.watch/' : 'www.facebook.com/') + short[1]
      return otherSource('facebook', 'short:' + path, 'https://' + path + '/')
    }
    if (host === 'fb.watch') return null
    const video = /^\/(?:reels?|[\w.-]+\/videos(?:\/[\w.-]+)?)\/(\d+)\/?$/.exec(u.pathname)
    const id = video?.[1] ?? (/^\/(?:watch\/?|video\.php)$/.test(u.pathname) ? u.searchParams.get('v') : null)
    if (!id || !/^\d{1,25}$/.test(id)) return null
    return otherSource('facebook', id, 'https://www.facebook.com/watch/?v=' + id)
  }
  if (/^(?:(?:www|mobile|m)\.)?(?:x|twitter)\.com$/.test(host)) {
    const post = /^\/(\w+|i\/web)\/status\/(\d{1,25})(?:\/video\/([1-9]\d?))?\/?$/.exec(u.pathname)
    if (!post) return null
    const id = post[2] + (post[3] ? '/video/' + post[3] : '')
    return otherSource('twitter', id, 'https://x.com/' + post[1] + '/status/' + id)
  }
  if (['vimeo.com', 'www.vimeo.com', 'player.vimeo.com'].includes(host)) {
    const video = host === 'player.vimeo.com' ? /^\/video\/(\d+)\/?$/.exec(u.pathname) : /^\/(\d+)\/?$/.exec(u.pathname)
    if (!video || u.searchParams.has('h')) return null
    return otherSource('vimeo', video[1]!, 'https://vimeo.com/' + video[1])
  }
  return null
}

function gdriveId(u: URL): string | null {
  if (u.hostname.replace(/^www\./, '') !== 'drive.google.com') return null
  const byQuery = u.searchParams.get('id')
  if (byQuery) return byQuery
  const segments = u.pathname.split('/').filter(Boolean)
  const idx = segments.indexOf('d')
  return idx >= 0 ? (segments[idx + 1] ?? null) : null
}

export function normalizeSourceUrl(raw: string): NormalizedSource {
  const link = extractSourceLink(raw)
  const u = parseUrl(link)
  if (!u) throw new UnsupportedUrlError(raw)

  const yt = youtubeId(u)
  if (yt) {
    if (!YT_ID.test(yt)) throw new UnsupportedUrlError(raw)
    return { kind: 'youtube', externalId: yt, provisionalPublic: true, urlOriginal: link }
  }

  const social = tiktokSource(u) ?? socialVideo(u)
  if (social) return social

  const gd = gdriveId(u)
  if (gd) {
    if (!GDRIVE_ID.test(gd)) throw new UnsupportedUrlError(raw)
    return { kind: 'gdrive', externalId: gd, provisionalPublic: false, urlOriginal: link }
  }

  throw new UnsupportedUrlError(raw)
}
