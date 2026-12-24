import { createHmac, randomBytes } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import { Server, RequestError } from 'proxy-chain';

// Only stable, secret-free categories cross the runtime boundary.
export class SessionError extends Error {
  constructor(category, httpStatus = null, retryAfterEpochMs = null, responseFrom = null) {
    super(category);
    this.name = 'SessionError';
    this.category = category;
    this.httpStatus = httpStatus;
    this.retryAfterEpochMs = typeof retryAfterEpochMs === 'number' && Number.isFinite(retryAfterEpochMs)
      && retryAfterEpochMs > 0 ? retryAfterEpochMs : null;
    this.responseFrom = responseFrom;
  }
}

const sourcePhases = new Set(['profile', 'allocate_proxy', 'persist_egress', 'launch_browser', 'browser_egress',
  'source_navigation', 'source_context', 'read_cookies', 'stop_browser', 'verify_egress', 'metadata']);
const responseOrigins = new Set(['proxy', 'egress_probe', 'source']);

export function sessionDiagnostic(error) {
  return {
    category: error.category,
    httpStatus: Number.isInteger(error.httpStatus) && error.httpStatus >= 100 && error.httpStatus <= 599
      ? error.httpStatus : null,
    retryAfterEpochMs: error.retryAfterEpochMs,
    phase: sourcePhases.has(error.phase) ? error.phase : null,
    responseFrom: responseOrigins.has(error.responseFrom) ? error.responseFrom : null,
  };
}

export function retryAfterEpoch(value, now = Date.now()) {
  const header = typeof value === 'string' ? value.trim() : '';
  const after = /^\d+$/.test(header) ? now + Number(header) * 1000 : Date.parse(header);
  return Number.isFinite(after) ? after : null;
}

export function proxyCanRetry(error) {
  return error instanceof SessionError && ['PROXY_UNAVAILABLE', 'BROWSER_UNAVAILABLE', 'BROWSER_TIMEOUT'].includes(error.category)
    && error.httpStatus !== 429 && !(error.retryAfterEpochMs > Date.now());
}

function generatorUrl(value) {
  let url;
  try { url = new URL(value); }
  catch { throw new SessionError('PROXY_CONFIG'); }
  if (typeof value !== 'string' || !['http:', 'https:'].includes(url.protocol) || url.username || url.password
    || url.hash || url.pathname !== '/gen' || url.searchParams.get('count') !== '1'
    || url.searchParams.get('proto') !== 'http' || url.searchParams.get('stype') !== 'json'
    || url.searchParams.get('sessType') !== 'sticky') {
    throw new SessionError('PROXY_CONFIG');
  }
  return url;
}

function parseProxyApi(api) {
  if (!api || typeof api !== 'object') throw new SessionError('PROXY_CONFIG');
  const primary = generatorUrl(api.primaryUrl);
  const fallback = api.fallbackUrl === undefined ? null : generatorUrl(api.fallbackUrl);
  const { change } = api;
  if (change !== undefined && (!change || typeof change.key !== 'string' || !change.key.trim()
    || typeof change.ts !== 'string' || !/^\d+$/.test(change.ts)
    || ['ptype', 'zone', 'region'].some(name => !primary.searchParams.get(name)))) {
    throw new SessionError('PROXY_CONFIG');
  }
  return { primary, fallback, change };
}

export function validateConfig(config) {
  if (!config || !Number.isInteger(config.ttlSeconds) || config.ttlSeconds < 120 || config.ttlSeconds > 7200
    || typeof config.fingerprintKey !== 'string' || config.fingerprintKey.length < 32
    || typeof config.egressUrl !== 'string') {
    throw new SessionError('PROXY_CONFIG');
  }
  let probe;
  try { probe = new URL(config.egressUrl); } catch { throw new SessionError('PROXY_CONFIG'); }
  // Plain HTTP is permitted only for the deterministic loopback verifier.
  if (probe.username || probe.password
    || (probe.protocol !== 'https:' && !(probe.protocol === 'http:' && probe.hostname === '127.0.0.1'))) {
    throw new SessionError('PROXY_CONFIG');
  }
  if (config.proxyApi !== undefined) {
    parseProxyApi(config.proxyApi);
  } else if (typeof config.host !== 'string' || !/^[a-zA-Z0-9.-]+$/.test(config.host)
    || !Number.isInteger(config.port) || config.port < 1 || config.port > 65535
    || typeof config.password !== 'string' || !config.password || /[\r\n]/.test(config.password)
    || typeof config.usernameTemplate !== 'string' || config.usernameTemplate.split('{session}').length !== 2
    || /[\r\n:]/.test(config.usernameTemplate)) {
    throw new SessionError('PROXY_CONFIG');
  }
}

export function egressFingerprint(ip, key) {
  if (!isIP(ip)) throw new SessionError('PROXY_UNAVAILABLE');
  return createHmac('sha256', key).update(ip).digest('hex');
}

const probeUnavailable = () => new SessionError('PROXY_UNAVAILABLE', null, null, 'egress_probe');

function authority(hostname, port) {
  return `${hostname.toLowerCase().replace(/\.$/, '')}:${port}`;
}

function urlAuthority(url) {
  const { hostname, port, protocol } = new URL(url);
  return authority(hostname, port || (protocol === 'https:' ? 443 : 80));
}

function proxyResponseError(status, headers, responseFrom) {
  const auth = status === 407 || status === 597 || (responseFrom === 'proxy' && status === 401);
  return new SessionError(auth ? 'PROXY_AUTH' : 'PROXY_UNAVAILABLE',
    status === 597 ? 407 : status, retryAfterEpoch(headers['retry-after']), auth ? 'proxy' : responseFrom);
}

async function readEgress(target, proxyUrl, timeoutMs, signal, connectError) {
  const transport = target.protocol === 'https:' ? https : http;
  // Node 24 supports explicit per-agent proxy configuration. Never mutate the
  // process environment: internal database/storage requests use another route.
  const agent = new transport.Agent({ proxyEnv: {
    HTTP_PROXY: proxyUrl, HTTPS_PROXY: proxyUrl, NO_PROXY: '',
    http_proxy: proxyUrl, https_proxy: proxyUrl, no_proxy: '',
  } });
  let req, deadline;
  let abort;
  try {
    return await new Promise((resolve, reject) => {
      abort = () => reject(new SessionError('SESSION_CANCELLED'));
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) { abort(); return; }
      deadline = setTimeout(() => reject(probeUnavailable()), timeoutMs);
      req = transport.get(target, { agent, headers: { accept: 'application/json' } }, res => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(proxyResponseError(res.statusCode, res.headers, 'egress_probe'));
          return;
        }
        let body = '';
        res.on('data', chunk => {
          body += chunk;
          if (Buffer.byteLength(body) > 4096) reject(probeUnavailable());
        });
        res.on('error', () => reject(probeUnavailable()));
        res.on('end', () => {
          try {
            const ip = JSON.parse(body).ip;
            if (typeof ip !== 'string' || !isIP(ip)) throw new Error();
            resolve(ip);
          } catch { reject(probeUnavailable()); }
        });
      });
      req.on('error', error => {
        if (error.code === 'ERR_PROXY_TUNNEL') {
          reject(connectError() ?? proxyResponseError(error.statusCode, {}, 'proxy'));
        } else {
          reject(probeUnavailable());
        }
      });
    });
  } finally {
    clearTimeout(deadline);
    signal?.removeEventListener('abort', abort);
    req?.destroy();
    agent.destroy();
  }
}

const localProxyAddresses = new BlockList();
for (const [network, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['224.0.0.0', 3]]) {
  localProxyAddresses.addSubnet(network, bits);
}

function apiFailure(status = null, headers = {}) {
  const auth = [401, 403, 407].includes(status);
  return new SessionError(auth ? 'PROXY_AUTH' : 'PROXY_UNAVAILABLE',
    status, retryAfterEpoch(headers['retry-after']), 'proxy');
}

async function requestProxyApi(url, { deadlineEpochMs, signal }, readJson = true) {
  if (signal?.aborted) throw new SessionError('SESSION_CANCELLED');
  const remaining = Math.floor(Math.min(10_000, deadlineEpochMs - Date.now()));
  if (remaining <= 0) throw apiFailure();
  const timeout = AbortSignal.timeout(remaining);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const transport = url.protocol === 'https:' ? https : http;
  let response;
  try {
    // The API allowlists the worker's direct VPS address.
    response = await new Promise((resolve, reject) => {
      transport.get(url, { agent: false, signal: requestSignal, headers: { accept: 'application/json' } }, resolve)
        .once('error', reject);
    });
    if (response.statusCode !== 200) throw apiFailure(response.statusCode, response.headers);
    let body = '';
    response.setEncoding('utf8');
    for await (const chunk of response) {
      body += chunk;
      if (Buffer.byteLength(body) > 8192) throw apiFailure();
    }
    if (readJson) return JSON.parse(body);
  } catch (error) {
    if (signal?.aborted) throw new SessionError('SESSION_CANCELLED');
    throw error instanceof SessionError ? error : apiFailure();
  } finally {
    response?.destroy();
  }
}

async function generateProxySlot(url, options) {
  const result = await requestProxyApi(url, options);
  if (result?.code !== 200) throw apiFailure(Number.isInteger(result?.code) ? result.code : null);
  const slot = Array.isArray(result.data) && result.data.length === 1 ? result.data[0] : null;
  if (!slot || isIP(slot.ip) !== 4 || !Number.isInteger(slot.port) || slot.port < 1 || slot.port > 65535
    || (localProxyAddresses.check(slot.ip) && !(url.hostname === '127.0.0.1' && slot.ip === '127.0.0.1'))) {
    throw apiFailure();
  }
  return slot;
}

function rotateProxySlot(primary, slot, change, options) {
  const url = new URL('/change', primary);
  url.hostname = slot.ip;
  url.searchParams.set('key', change.key);
  url.searchParams.set('ts', change.ts);
  for (const name of ['ptype', 'zone', 'region']) url.searchParams.set(name, primary.searchParams.get(name));
  url.searchParams.set('port', String(slot.port));
  // Verify the new exit through the same slot. The provider's response body varies.
  return requestProxyApi(url, options, false);
}

function createApiLeaseSource(api) {
  const { primary, fallback, change } = parseProxyApi(api);
  let primarySlot;
  let usingFallback = false;
  return async (open, options) => {
    const openSlot = slot => open(new URL(`http://${slot.ip}:${slot.port}`));
    const openFallback = async error => {
      if (!fallback || !['PROXY_AUTH', 'PROXY_UNAVAILABLE'].includes(error.category)) throw error;
      usingFallback = true;
      return openSlot(await generateProxySlot(fallback, options));
    };
    if (usingFallback) return openSlot(await generateProxySlot(fallback, options));
    if (primarySlot && change) {
      try {
        await rotateProxySlot(primary, primarySlot, change, options);
        return await openSlot(primarySlot);
      } catch (error) {
        return openFallback(error);
      }
    }
    try { primarySlot = await generateProxySlot(primary, options); }
    catch (error) { return openFallback(error); }
    return openSlot(primarySlot);
  };
}

function authenticatedUpstream(config) {
  const url = new URL(`http://${config.host}:${config.port}`);
  url.username = config.usernameTemplate.replace('{session}', randomBytes(4).toString('hex'));
  url.password = config.password;
  return url;
}

export function createLeaseAllocator(config) {
  let apiSource;
  return async ({ excludedEgress = [], maxAllocations = 2,
    deadlineEpochMs = Date.now() + 120_000, signal, sourceUrl, onProxyBytes } = {}) => {
    validateConfig(config);
    if (![1, 2].includes(maxAllocations) || !Array.isArray(excludedEgress)) throw new SessionError('PROXY_CONFIG');
    if (config.proxyApi && !apiSource) apiSource = createApiLeaseSource(config.proxyApi);
    const options = { excludedEgress, deadlineEpochMs, signal, sourceUrl, onProxyBytes };
    let lastError = probeUnavailable();
    for (let allocation = 0; allocation < maxAllocations; allocation++) {
      if (signal?.aborted) throw new SessionError('SESSION_CANCELLED');
      if (deadlineEpochMs <= Date.now()) break;
      const open = upstream => openLease(config, upstream, options);
      try {
        return apiSource ? await apiSource(open, options) : await open(authenticatedUpstream(config));
      } catch (error) {
        lastError = error instanceof SessionError ? error : probeUnavailable();
        if (!proxyCanRetry(lastError)) throw lastError;
      }
    }
    throw lastError;
  };
}

export function allocateLease(config, options) {
  return createLeaseAllocator(config)(options);
}

async function openLease(config, upstream, { excludedEgress, deadlineEpochMs, signal, sourceUrl, onProxyBytes }) {
  const target = new URL(config.egressUrl);
  const probeAuthority = urlAuthority(target);
  const trackedAuthorities = new Set([probeAuthority]);
  if (sourceUrl) trackedAuthorities.add(urlAuthority(sourceUrl));
  const traffic = { upstreamRxBytes: 0, upstreamTxBytes: 0, blockedMediaConnections: 0 };
  const connectErrors = new Map();
  const cooldowns = new Map();
  const relay = new Server({ host: '127.0.0.1', port: 0, verbose: false,
    prepareRequestFunction: ({ hostname, port }) => {
      const host = hostname.toLowerCase().replace(/\.$/, '');
      // Source pages may autoplay even when the player is paused. Keep bulk
      // YouTube media off the paid relay; manifests remain source metadata.
      if ((host === 'googlevideo.com' || host.endsWith('.googlevideo.com'))
        && host !== 'manifest.googlevideo.com') {
        traffic.blockedMediaConnections++;
        throw new RequestError('Media transfer requires a direct connection', 403);
      }
      const connection = authority(host, port);
      const customTag = trackedAuthorities.has(connection) ? connection : undefined;
      return { upstreamProxyUrl: upstream.href, customTag };
    } });
  relay.on('tunnelConnectFailed', ({ customTag, response }) => {
    const error = proxyResponseError(response.statusCode, response.headers, 'proxy');
    if (customTag) connectErrors.set(customTag, error);
    if (error.retryAfterEpochMs) {
      cooldowns.set(error.httpStatus, Math.max(error.retryAfterEpochMs, cooldowns.get(error.httpStatus) ?? 0));
    }
  });
  relay.on('tunnelConnectResponded', ({ customTag }) => {
    if (customTag) connectErrors.delete(customTag);
  });
  relay.on('connectionClosed', ({ stats }) => {
    traffic.upstreamRxBytes += stats?.trgRxBytes ?? 0;
    traffic.upstreamTxBytes += stats?.trgTxBytes ?? 0;
  });
  const metrics = () => {
    const result = { ...traffic };
    for (const id of relay.getConnectionIds()) {
      const stats = relay.getConnectionStats(id);
      result.upstreamRxBytes += stats?.trgRxBytes ?? 0;
      result.upstreamTxBytes += stats?.trgTxBytes ?? 0;
    }
    return result;
  };
  // Do not forward raw requestFailed events: their URLs may contain secrets.
  relay.on('requestFailed', () => {});
  let closed = false, closePromise;
  let expiryTimer;
  const close = () => closePromise ??= (async () => {
    closed = true;
    clearTimeout(expiryTimer);
    try { await relay.close(true); }
    catch { throw new SessionError('BROWSER_CLEANUP'); }
    finally {
      const { upstreamRxBytes, upstreamTxBytes } = metrics();
      onProxyBytes?.(upstreamRxBytes + upstreamTxBytes);
    }
  })();
  try {
    await relay.listen();
    const proxyUrl = `http://127.0.0.1:${relay.port}`;
    const expiresAt = Date.now() + config.ttlSeconds * 1000;
    const probe = (deadline = expiresAt) => {
      connectErrors.delete(probeAuthority);
      const remaining = Math.min(10_000, deadline - Date.now(), expiresAt - Date.now());
      if (remaining <= 0) throw probeUnavailable();
      return readEgress(target, proxyUrl, remaining, signal, () => connectErrors.get(probeAuthority));
    };
    const fingerprint = egressFingerprint(await probe(deadlineEpochMs), config.fingerprintKey);
    if (excludedEgress.includes(fingerprint)) throw probeUnavailable();
    expiryTimer = setTimeout(() => { void close().catch(() => {}); }, expiresAt - Date.now());
    expiryTimer.unref();
    return {
      fingerprint, expiresAt, proxyUrl, close, metrics,
      connectFailure: url => connectErrors.get(urlAuthority(url)),
      clearCooldowns: () => cooldowns.clear(),
      proxyRetryAfter: status => {
        const after = cooldowns.get(status);
        return after > Date.now() ? after : null;
      },
      async verify(deadline = expiresAt) {
        try {
          if (closed || Date.now() >= expiresAt
            || egressFingerprint(await probe(deadline), config.fingerprintKey) !== fingerprint) {
            throw probeUnavailable();
          }
        } catch (error) { await close(); throw error; }
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
