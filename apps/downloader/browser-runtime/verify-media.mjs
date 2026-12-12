import { createHash } from 'node:crypto';
import { Agent, fetch } from 'undici';
import { SessionError } from './proxy.mjs';

// Resolution may use CLIProxy. No media request is made until its source
// session is closed. An explicit Agent bypasses any global proxy dispatcher.
export async function probeResolvedMedia(session, resolve, { maxBytes = 65536 } = {}) {
  let handoff, resolutionError;
  try { handoff = await resolve(); }
  catch (error) { resolutionError = error; }
  try { await session.close(); }
  catch { return { ok: false, transport: 'direct', requestStarted: false,
    category: 'BROWSER_CLEANUP', sourceClosedBeforeMedia: false }; }
  const base = { transport: 'direct', sourceClosedBeforeMedia: true, requestStarted: false };
  if (resolutionError) return { ...base, ok: false,
    category: resolutionError instanceof SessionError ? resolutionError.category : 'EXTRACTOR',
    httpStatus: resolutionError instanceof SessionError ? resolutionError.httpStatus : null };
  let target;
  try { target = new URL(handoff.url); } catch { return { ...base, ok: false, category: 'EXTRACTOR' }; }
  if (target.username || target.password || (target.protocol !== 'https:'
    && !(target.protocol === 'http:' && target.hostname === '127.0.0.1'))) {
    return { ...base, ok: false, category: 'EXTRACTOR' };
  }
  const remaining = Math.min(20_000, handoff.expiresAt - Date.now());
  if (!Number.isFinite(remaining) || remaining <= 0) return { ...base, ok: false, category: 'SESSION_EXPIRED' };
  const headers = new Headers(handoff.headers);
  headers.delete('proxy-authorization');
  headers.delete('proxy-connection');
  headers.set('range', `bytes=0-${maxBytes - 1}`);
  const requestBase = { ...base, requestStarted: true, urlHasIpParameter: target.searchParams.has('ip'),
    ipIncludedInSignature: (target.searchParams.get('sparams') ?? '').split(',').includes('ip'), redirects: [] };
  const dispatcher = new Agent({ connect: { timeout: Math.min(10_000, remaining) } });
  try {
    const signal = AbortSignal.timeout(remaining);
    let response;
    for (;;) {
      response = await fetch(target, { dispatcher, headers, redirect: 'manual', signal });
      if (![301, 302, 303, 307, 308].includes(response.status)) break;
      const location = response.headers.get('location');
      await response.body?.cancel();
      let next;
      try { if (location) next = new URL(location, target); } catch {}
      const sameOrigin = next?.origin === target.origin;
      const youtubeCdn = next?.protocol === 'https:' && !next.port
        && target.hostname.endsWith('.googlevideo.com') && next.hostname.endsWith('.googlevideo.com');
      if (requestBase.redirects.length >= 3 || !next || next.username || next.password
        || (!sameOrigin && !youtubeCdn)) {
        return { ...requestBase, ok: false, category: 'DIRECT_MEDIA_REDIRECT', httpStatus: response.status };
      }
      if (!sameOrigin) {
        headers.delete('authorization');
        headers.delete('cookie');
      }
      requestBase.redirects.push(response.status);
      target = next;
    }
    if (![200, 206].includes(response.status)) {
      await response.body?.cancel();
      return { ...requestBase, ok: false, category: 'DIRECT_MEDIA_HTTP', httpStatus: response.status };
    }
    const digest = createHash('sha256');
    const reader = response.body.getReader();
    let bytes = 0;
    try {
      while (bytes < maxBytes) {
        const next = await reader.read();
        if (next.done) break;
        bytes += next.value.byteLength;
        digest.update(next.value);
      }
    } finally { await reader.cancel(); }
    const contentType = response.headers.get('content-type');
    const ok = bytes > 0 && bytes <= maxBytes && /^(audio|video)\//.test(contentType ?? '');
    return { ...requestBase, ok, httpStatus: response.status, bytes, contentType, sha256: digest.digest('hex') };
  } catch { return { ...requestBase, ok: false, category: 'DIRECT_MEDIA_NETWORK' }; }
  finally { await dispatcher.destroy(); }
}
