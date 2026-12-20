import { mkdir, realpath, lstat, rm, writeFile, readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import {
  allocateLease, egressFingerprint, ProxyTransportFailure, retryAfterEpoch, sessionDiagnostic, SessionError, validateConfig,
} from './proxy.mjs';
import { allocateFromProvider, configured711Proxy, primary711Proxy, workerStandby } from './allocator.mjs';
import { launchMcp } from './mcp.mjs';
import { readSourceContext, refusedPlaybackStatuses, watchVideoId } from './watch-page.mjs';
import { resolveShareUrl } from './share-links.mjs';

const textOf = result => (result?.content ?? []).filter(c => c.type === 'text').map(c => c.text).join('\n');
function jsonOf(result) {
  try { return JSON.parse(textOf(result).match(/```json\s*([\s\S]*?)\s*```/)[1]); }
  catch { throw new SessionError('BROWSER_UNAVAILABLE'); }
}

function validate(input) {
  if (!input || typeof input.jobId !== 'string' || !input.jobId || !input.workerId
    || !Number.isInteger(input.attempt) || input.attempt < 1 || !Array.isArray(input.excludedEgress)
    || typeof input.profileDir !== 'string' || !isAbsolute(input.profileDir)
    || !Number.isFinite(input.deadlineEpochMs) || input.deadlineEpochMs <= Date.now()) throw new SessionError('BROWSER_CONFIG');
  let url;
  try { url = new URL(input.url); } catch { throw new SessionError('BROWSER_CONFIG'); }
  if (url.username || url.password || !['https:', 'http:'].includes(url.protocol)) throw new SessionError('BROWSER_CONFIG');
}

function cookieJar(header, hostname, secure) {
  const lines = ['# Netscape HTTP Cookie File'];
  for (const entry of header.split(/;\s*/)) {
    const split = entry.indexOf('=');
    if (split <= 0 || /[\r\n\t]/.test(entry)) continue;
    // Exact host scope avoids expanding a browser cookie to unrelated subdomains.
    lines.push([hostname, 'FALSE', '/', secure ? 'TRUE' : 'FALSE', '0', entry.slice(0, split), entry.slice(split + 1)].join('\t'));
  }
  return lines.join('\n') + '\n';
}

export async function startSession(input, options = {}) {
  validate(input);
  const deadlineEpochMs = Math.min(input.deadlineEpochMs, Date.now() + 120_000);
  const config = options.config ?? JSON.parse(await readFile(process.env.CLIPROXY_SESSION_CONFIG_FILE, 'utf8'));
  const excludedEgress = [...input.excludedEgress];
  if (config.provider !== undefined) validateConfig(config);
  if (config.provider === '711proxy') {
    if (new URL(input.url).protocol !== 'https:') throw new SessionError('PROXY_CONFIG');
    return startLeaseSession(input, options, {
      config, deadlineEpochMs, excludedEgress, allocator: primary711Proxy(config), httpsSourceOnly: true,
    });
  }
  let standby = workerStandby(config);
  if (options.enableAllocatorFailover === true) {
    if (typeof options.allocatorRequest !== 'function') throw new SessionError('PROXY_CONFIG');
    standby = configured711Proxy(config.fallback711Proxy);
  }
  const httpsSourceOnly = Boolean(standby);
  if (httpsSourceOnly && new URL(input.url).protocol !== 'https:') throw new SessionError('PROXY_CONFIG');
  const bootstrap = { config, deadlineEpochMs, excludedEgress, httpsSourceOnly };
  try {
    return await startLeaseSession(input, options, bootstrap);
  } catch (error) {
    const eligible = error instanceof ProxyTransportFailure
      && (error.phase === 'allocate_proxy' || error.phase === 'browser_egress');
    if (!error.beforeSource || !eligible || options.signal?.aborted || Date.now() + 4000 >= deadlineEpochMs) throw error;
    await options.onEvent?.('bootstrap_retry', sessionDiagnostic(error));
  }
  return startLeaseSession(input, options, { ...bootstrap, allocator: standby });
}

async function startLeaseSession(input, options, { config, deadlineEpochMs, excludedEgress, allocator, httpsSourceOnly }) {
  const signal = options.signal;
  const checkCancelled = () => { if (signal?.aborted) throw new SessionError('SESSION_CANCELLED'); };
  checkCancelled();
  let lease, mcp, profileOwned = false, profileReal, closed = false, metadataClient, closePromise;
  let sourceStarted = false;
  let phase = 'profile';
  const close = () => closePromise ??= (async () => {
    closed = true;
    signal?.removeEventListener('abort', closeOnAbort);
    try { await metadataClient?.close(); } finally {
      let browserStopped = !mcp;
      try { await mcp?.close(); browserStopped = true; } finally {
        try { await lease?.close(); } finally {
          // Retain process identity markers if Chrome could still be alive.
          // The supervisor must contain/reap it before removing its profile.
          if (profileOwned && browserStopped) {
            const current = await lstat(input.profileDir).catch(() => null);
            if (current && !current.isSymbolicLink() && await realpath(input.profileDir) === profileReal) {
              await rm(input.profileDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
            }
          }
        }
      }
    }
  })();
  const closeOnAbort = () => { void close().catch(() => {}); };
  const remaining = (capMs = 25_000) => {
    checkCancelled();
    const ms = deadlineEpochMs - Date.now();
    if (ms <= 0) throw new SessionError('BROWSER_TIMEOUT');
    return Math.min(ms, capMs);
  };
  const tool = async (name, args, capMs) => {
    const timeout = remaining(capMs);
    let cancel;
    const cancelled = new Promise((_, reject) => {
      cancel = () => reject(new SessionError('SESSION_CANCELLED'));
      signal?.addEventListener('abort', cancel, { once: true });
      if (signal?.aborted) cancel();
    });
    try { return await Promise.race([mcp.tool(name, args, timeout), cancelled]); }
    finally { signal?.removeEventListener('abort', cancel); }
  };
  const evaluate = async (pageId, source) => jsonOf(await tool('evaluate_script', {
    pageId, function: source, waitForStableDom: false,
  }));
  const navigate = args => {
    // MCP 1.16 waits for goto, then navigation, then stable DOM. Leave room
    // for both inner waits and DOM/IPC work inside the outer request deadline.
    const budget = remaining();
    if (budget <= 4000) throw new SessionError('BROWSER_TIMEOUT');
    const timeout = Math.min(8000, Math.floor((budget - 4000) / 2));
    return tool('navigate_page', { ...args, timeout });
  };
  try {
    try { await mkdir(input.profileDir, { mode: 0o700 }); }
    catch { throw new SessionError('BROWSER_CONFIG'); }
    profileOwned = true;
    profileReal = await realpath(input.profileDir);
    checkCancelled();
    phase = 'allocate_proxy';
    const allocatedRoute = allocator
      ? await allocateFromProvider(allocator, { deadlineEpochMs, signal, request: options.allocatorRequest }) : undefined;
    const acquire = options.leaseFactory ?? allocateLease;
    lease = await acquire(config, { excludedEgress, maxAllocations: 1, deadlineEpochMs, signal, sourceUrl: input.url,
      allocatedRoute, deferSource: true, httpsSourceOnly, onProxyBytes: options.onProxyBytes });
    checkCancelled();
    phase = 'persist_egress';
    await options.onEvent?.('lease_verified', { egressFingerprint: lease.fingerprint });
    excludedEgress.push(lease.fingerprint);
    checkCancelled();
    phase = 'launch_browser';
    mcp = await (options.mcpFactory ?? launchMcp)({ profileDir: input.profileDir,
      proxyUrl: lease.proxyUrl, deadlineEpochMs, signal,
      executablePath: options.executablePath ?? process.env.BROWSER_EXECUTABLE });
    checkCancelled();
    const pages = textOf(await tool('list_pages', {}, 60_000));
    const pageId = Number(pages.match(/(?:^|\n)(\d+):/m)?.[1]);
    if (!pageId) throw new SessionError('BROWSER_UNAVAILABLE');
    phase = 'browser_egress';
    await navigate({ pageId, type: 'url', url: config.egressUrl });
    const ip = await evaluate(pageId, '() => JSON.parse(document.body.innerText).ip');
    if (egressFingerprint(ip, config.fingerprintKey) !== lease.fingerprint) {
      throw new SessionError('PROXY_UNAVAILABLE', null, null, 'egress_probe');
    }
    const pauseScript = `(() => { HTMLMediaElement.prototype.play = function () { this.pause(); return Promise.resolve(); }; })();`;
    phase = 'source_navigation';
    sourceStarted = true;
    lease.openSource();
    const timeout = AbortSignal.timeout(Math.floor(remaining(12_000)));
    const videoUrl = await resolveShareUrl(input.url, lease.proxyUrl,
      signal ? AbortSignal.any([signal, timeout]) : timeout, options.shareRequest);
    await navigate({ pageId, type: 'url', url: videoUrl, initScript: pauseScript });
    phase = 'source_context';
    const requested = new URL(videoUrl);
    const id = watchVideoId(requested);
    const contextArgs = JSON.stringify([id, refusedPlaybackStatuses]);
    const browserState = await evaluate(pageId, `() => (${readSourceContext.toString()})(...${contextArgs})`);
    const source = new URL(browserState.url);
    const documentFailed = browserState.documentStatus >= 400;
    const status = documentFailed ? browserState.documentStatus : browserState.headStatus;
    let retry = browserState.retryAfter;
    if (documentFailed) {
      try {
        const list = textOf(await tool('list_network_requests', { pageId, resourceTypes: ['document'] }, 3000));
        const request = list.split('\n').map(line => line.match(/^reqid=(\d+) GET (\S+)/))
          .findLast(entry => entry?.[2] === source.href);
        if (request) {
          const detail = textOf(await tool('get_network_request', { pageId, reqid: Number(request[1]) }, 3000));
          const headers = detail.split(/^#+ Response Headers\s*$/im)[1]?.split(/^#+ /m)[0];
          retry = headers?.match(/^\s*-?\s*retry-after:\s*([^\r\n]+)$/im)?.[1];
        }
      } catch { /* Keep the confirmed HTTP status if the diagnostic is unavailable. */ }
    }
    const retryAfter = retryAfterEpoch(retry);
    const denied = [401, 403].includes(status);
    if (denied || (browserState.playbackReason && !documentFailed)) {
      const refusal = new SessionError('SOURCE_RESTRICTED', denied ? status : null, retryAfter, 'source');
      if (!denied) refusal.playbackReason = browserState.playbackReason;
      throw refusal;
    }
    if (documentFailed || [404, 410, 429].includes(status) || (status >= 400 && retryAfter !== null)) {
      throw new SessionError('SOURCE_HTTP', status, retryAfter, 'source');
    }
    if (source.hostname !== requested.hostname) throw new SessionError('SOURCE_REDIRECT');
    phase = 'read_cookies';
    const requests = textOf(await tool('list_network_requests', { pageId, resourceTypes: ['fetch'] }));
    const matching = requests.split('\n').filter(line => line.includes(' HEAD ') && line.includes(source.origin));
    const reqid = Number(matching.at(-1)?.match(/reqid=(\d+)/)?.[1]);
    let cookieHeader = browserState.cookie ?? '';
    if (reqid) {
      const detail = textOf(await tool('get_network_request', { pageId, reqid }));
      cookieHeader = detail.match(/^\s*-?\s*cookie:\s*(.+)$/im)?.[1] ?? cookieHeader;
    }
    phase = 'stop_browser';
    // Release Chrome before extraction so it does not compete for the source worker's memory.
    await mcp.close();
    mcp = undefined;
    phase = 'verify_egress';
    await lease.verify(deadlineEpochMs);
    lease.clearCooldowns();
    const cookieFile = join(input.profileDir, 'cookies.txt');
    await writeFile(cookieFile, cookieJar(cookieHeader, source.hostname, source.protocol === 'https:'), { mode: 0o600 });
    const ready = { proxyUrl: lease.proxyUrl, cookieFile, userAgent: browserState.userAgent,
      egressFingerprint: lease.fingerprint, expiresAt: lease.expiresAt, extractorArgs: [],
      ...(browserState.pageMetadata ? { pageMetadata: browserState.pageMetadata } : {}) };
    if (videoUrl !== input.url) ready.resolvedUrl = videoUrl;
    remaining();
    signal?.addEventListener('abort', closeOnAbort, { once: true });
    return {
      ready, close, metrics: lease.metrics, proxyRetryAfter: lease.proxyRetryAfter,
      async metadata(url) {
        if (closed || Date.now() >= lease.expiresAt - 60_000) throw new SessionError('SESSION_EXPIRED');
        await lease.verify();
        if (!metadataClient) {
          const { createMetadataClient } = await import('./metadata.mjs');
          metadataClient = await createMetadataClient(ready, cookieHeader);
        }
        return metadataClient.metadata(url);
      },
    };
  } catch (error) {
    const target = phase === 'browser_egress' ? config.egressUrl
      : ['source_navigation', 'source_context'].includes(phase) ? input.url : null;
    const failure = error instanceof SessionError && error.responseFrom === 'source'
      ? error : (target && lease?.connectFailure(target)) || error;
    try { await close(); }
    catch {
      const failure = new SessionError('BROWSER_CLEANUP');
      failure.phase = phase;
      throw failure;
    }
    const safe = signal?.aborted ? new SessionError('SESSION_CANCELLED')
      : failure instanceof SessionError ? failure : new SessionError('BROWSER_UNAVAILABLE');
    safe.phase = phase;
    safe.beforeSource = !sourceStarted;
    safe.traffic = lease?.metrics();
    throw safe;
  }
}
