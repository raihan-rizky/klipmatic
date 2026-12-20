import { fetch, ProxyAgent } from 'undici';
import { retryAfterEpoch, SessionError } from './proxy.mjs';

// Only known share paths can initiate a lookup. Every hop stays on the same
// platform and uses the worker's existing lease, without browser credentials.
function platform(url) {
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return null;
  if (['vm.tiktok.com', 'vt.tiktok.com', 'www.tiktok.com', 'm.tiktok.com', 'tiktok.com'].includes(url.hostname)) return 'tiktok';
  if (['fb.watch', 'facebook.com', 'www.facebook.com', 'm.facebook.com'].includes(url.hostname)) return 'facebook';
  return null;
}

function isSharePath(url) {
  if (['vm.tiktok.com', 'vt.tiktok.com', 'fb.watch'].includes(url.hostname)) {
    return /^\/[\w-]{4,64}\/?$/.test(url.pathname);
  }
  if (platform(url) === 'tiktok') return /^\/t\/[\w-]{4,64}\/?$/.test(url.pathname);
  return /^\/share\/[rv]\/[\w-]{4,64}\/?$/.test(url.pathname);
}

function videoUrl(url, provider) {
  if (provider === 'tiktok') {
    const video = /^\/(?:(@[\w.-]+)\/video|share\/video|video|v|embed(?:\/v2)?|player\/v1)\/(\d{6,25})(?:\.html)?\/?$/.exec(url.pathname);
    if (video) return 'https://www.tiktok.com/' + (video[1] ?? 'share') + '/video/' + video[2];
  } else {
    const video = /^\/(?:reels?|[\w.-]+\/videos(?:\/[\w.-]+)?)\/(\d{1,25})\/?$/.exec(url.pathname);
    const id = video?.[1] ?? (/^\/(?:watch\/?|video\.php)$/.test(url.pathname) ? url.searchParams.get('v') : null);
    if (id && /^\d{1,25}$/.test(id)) return 'https://www.facebook.com/watch/?v=' + id;
  }
  throw new SessionError('SOURCE_UNSUPPORTED');
}

export async function resolveShareUrl(input, proxyUrl, signal, request = fetch) {
  let current = new URL(input);
  const provider = platform(current);
  if (!provider || !isSharePath(current)) return input;
  const dispatcher = new ProxyAgent(proxyUrl);
  try {
    const visited = new Set();
    while (visited.size < 4 && !visited.has(current.href)) {
      visited.add(current.href);
      const response = await request(current, { redirect: 'manual', dispatcher, signal });
      await response.body?.cancel();
      if (response.status >= 400) {
        throw new SessionError('SOURCE_HTTP', response.status, retryAfterEpoch(response.headers.get('retry-after')), 'source');
      }
      const location = response.headers.get('location');
      if (![301, 302, 303, 307, 308].includes(response.status) || !location) break;
      const next = URL.parse(location, current);
      if (!next || platform(next) !== provider) break;
      if (!isSharePath(next)) return videoUrl(next, provider);
      current = next;
    }
    throw new SessionError('SOURCE_UNSUPPORTED');
  } finally {
    await dispatcher.destroy();
  }
}
