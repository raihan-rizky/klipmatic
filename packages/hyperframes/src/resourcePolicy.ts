export function scopedResourcePolicy(origin: string, prefix: string, paths: ReadonlySet<string>): (url: string) => boolean {
  const base = new URL(origin)
  if (!['http:', 'https:'].includes(base.protocol) || base.origin !== origin || !/^\/(?:bundle|preview)\/[A-Za-z0-9_.-]+\/$/.test(prefix)) throw new Error('Invalid resource scope.')
  return input => {
    if (/[\\%?#\u0000-\u0020]/.test(input) || /\/\.{1,2}(?:\/|$)/.test(input)) return false
    try {
      const url = new URL(input)
      if (url.origin !== base.origin || url.username || url.password || !url.pathname.startsWith(prefix)) return false
      return paths.has(url.pathname.slice(prefix.length))
    } catch { return false }
  }
}
