import { Innertube } from 'youtubei.js';
import { fetch, ProxyAgent } from 'undici';
import { retryAfterEpoch, SessionError } from './proxy.mjs';
import { refusedPlaybackStatuses } from './watch-page.mjs';

export function sourceHttpError(response, now = Date.now()) {
  const category = [401, 403].includes(response.status) ? 'SOURCE_RESTRICTED' : 'SOURCE_HTTP';
  return new SessionError(category, response.status, retryAfterEpoch(response.headers.get('retry-after'), now), 'source');
}

export function metadataFromInfo(info) {
  if (refusedPlaybackStatuses.includes(info.playability_status?.status)) {
    throw new SessionError('SOURCE_RESTRICTED', null, null, 'source');
  }
  const video = info.basic_info ?? {};
  return {
    title: video.title ?? null,
    channel: video.author ?? null,
    duration_sec: Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null,
    availability: video.is_private === true ? 'private' : video.is_unlisted === true ? 'unlisted'
      : video.is_private === false && video.is_unlisted === false ? 'public' : null,
    thumbnail_url: video.thumbnail?.[0]?.url ?? null,
    provider: 'youtubei.js',
  };
}

export async function createMetadataClient(ready, cookieHeader) {
  const dispatcher = new ProxyAgent(ready.proxyUrl);
  const request = async (input, init = {}) => {
    const target = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    const headers = new Headers(init.headers ?? input.headers);
    headers.set('user-agent', ready.userAgent);
    headers.delete('cookie');
    if (target.hostname === 'www.youtube.com' && cookieHeader) headers.set('cookie', cookieHeader);
    const timeoutMs = Math.min(20_000, ready.expiresAt - Date.now() - 60_000);
    if (timeoutMs <= 0) throw new SessionError('SESSION_EXPIRED');
    const response = await fetch(target, { ...init, headers, dispatcher,
      signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
    if (response.status >= 400) throw sourceHttpError(response);
    return response;
  };
  try {
    const client = await Innertube.create({ fetch: request, cookie: cookieHeader,
      user_agent: ready.userAgent, generate_session_locally: true, retrieve_player: false,
      enable_session_cache: false });
    return {
      async metadata(url) {
        const parsed = new URL(url);
        const id = parsed.hostname === 'youtu.be' ? parsed.pathname.slice(1)
          : parsed.searchParams.get('v') ?? parsed.pathname.match(/^\/shorts\/([^/]+)/)?.[1];
        if (!['youtu.be', 'youtube.com', 'www.youtube.com'].includes(parsed.hostname)
          || !/^[a-zA-Z0-9_-]{11}$/.test(id ?? '')) throw new SessionError('SOURCE_UNSUPPORTED');
        try { return metadataFromInfo(await client.getBasicInfo(id)); }
        catch (error) {
          if (error instanceof SessionError) throw error;
          if (refusedPlaybackStatuses.includes(error.info?.status)) {
            throw new SessionError('SOURCE_RESTRICTED', null, null, 'source');
          }
          throw new SessionError('EXTRACTOR');
        }
      },
      close: () => dispatcher.destroy(),
    };
  } catch (error) { await dispatcher.destroy(); throw error; }
}
