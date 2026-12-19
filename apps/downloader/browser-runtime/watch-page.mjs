export function watchVideoId(url) {
  const id = url.searchParams.get('v');
  return url.origin === 'https://www.youtube.com' && url.pathname === '/watch'
    && url.searchParams.getAll('v').length === 1 && /^[a-zA-Z0-9_-]{11}$/.test(id ?? '') ? id : null;
}

export const refusedPlaybackStatuses = ['LOGIN_REQUIRED', 'AGE_CHECK_REQUIRED', 'AGE_VERIFICATION_REQUIRED',
  'CONTENT_CHECK_REQUIRED', 'UNPLAYABLE', 'ERROR'];

export const playbackReasons = new Set([...refusedPlaybackStatuses, 'ACCOUNT_REDIRECT', 'BOT_CHECK',
  'CAPTCHA', 'GEO_RESTRICTED', 'PRIVATE', 'VIDEO_UNAVAILABLE']);

// Chrome evaluates this function in the page's main world.
export async function readSourceContext(expectedId, refusedStatuses) {
  const url = new URL(location.href);
  const sameWatch = expectedId && url.origin === 'https://www.youtube.com' && url.pathname === '/watch'
    && url.searchParams.getAll('v').length === 1 && url.searchParams.get('v') === expectedId;
  const documentStatus = expectedId ? globalThis.performance?.getEntriesByType('navigation')[0]?.responseStatus : 0;
  const player = sameWatch ? window.ytInitialPlayerResponse : undefined;
  const details = player?.videoDetails;
  const playback = player?.playabilityStatus;
  const status = playback?.status;
  // Keep localized messages inside the page. An unfamiliar message retains the player's status.
  function refusalReason() {
    if (expectedId && url.origin === 'https://accounts.google.com') return 'ACCOUNT_REDIRECT';
    if (!sameWatch || (details?.videoId && details.videoId !== expectedId) || !refusedStatuses.includes(status)) {
      return null;
    }
    const screen = playback.errorScreen;
    if (screen?.playerCaptchaViewModel) return 'CAPTCHA';
    const renderer = screen?.playerErrorMessageRenderer;
    const messages = Array.isArray(playback.messages) ? playback.messages : [];
    const runs = renderer?.subreason?.runs;
    const text = [playback.reason, renderer?.reason?.simpleText, renderer?.subreason?.simpleText,
      ...messages, ...(Array.isArray(runs) ? runs.map(run => run?.text) : [])]
      .filter(value => typeof value === 'string').join(' ');
    if (/not made this video available in your country/i.test(text)) return 'GEO_RESTRICTED';
    if (status === 'LOGIN_REQUIRED') {
      if (/not a bot|bukan robot/i.test(text)) return 'BOT_CHECK';
      if (/confirm your age|inappropriate for some users/i.test(text)) return 'AGE_CHECK_REQUIRED';
      if (/private video|video is private/i.test(text)) return 'PRIVATE';
    }
    if (status === 'ERROR' && /^video unavailable\b/i.test(text)) return 'VIDEO_UNAVAILABLE';
    return status;
  }
  const playbackReason = refusalReason();

  for (const media of document.querySelectorAll('video,audio')) {
    media.autoplay = false;
    media.pause();
  }
  // Inspect the existing cookie-capture HEAD only after checking the document.
  const head = playbackReason || documentStatus >= 400 || (expectedId && !sameWatch) ? null
    : await fetch(url.href, { method: 'HEAD', cache: 'no-store', redirect: 'error',
      signal: AbortSignal.timeout(3000) }).catch(() => null);
  const headStatus = expectedId ? head?.status : undefined;
  const context = { url: location.href, userAgent: navigator.userAgent, cookie: document.cookie,
    documentStatus, playbackReason, headStatus,
    retryAfter: headStatus >= 400 ? head.headers?.get('retry-after')?.slice(0, 128) : null };

  const durationSec = /^\d+$/.test(details?.lengthSeconds ?? '') ? Number(details.lengthSeconds) : 0;
  const title = typeof details?.title === 'string' ? details.title.trim().slice(0, 4096) : '';
  if (status !== 'OK' || documentStatus !== 200 || details?.videoId !== expectedId
      || !Number.isSafeInteger(durationSec) || durationSec <= 0 || !title || location.href !== url.href) return context;

  const isUnlisted = player.microformat?.playerMicroformatRenderer?.isUnlisted;
  const availability = details.isPrivate === true ? 'private' : isUnlisted === true ? 'unlisted'
    : details.isPrivate === false && isUnlisted === false ? 'public' : 'unknown';
  let thumbnailUrl = null;
  try {
    const image = new URL(details.thumbnail?.thumbnails?.[0]?.url);
    if (image.origin === 'https://i.ytimg.com' && image.href.length <= 2048 && !image.username && !image.password
        && image.pathname.split('/')[2] === expectedId && !image.search && !image.hash) thumbnailUrl = image.href;
  } catch { /* A source thumbnail is optional. */ }
  return { ...context, pageMetadata: { videoId: expectedId, durationSec, title,
    channel: typeof details.author === 'string' ? details.author.slice(0, 1024) : null,
    availability, thumbnailUrl } };
}
