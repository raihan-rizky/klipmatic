import { createHmac, randomBytes } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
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

export function validateConfig(config) {
  if (!config || typeof config.host !== 'string' || !/^[a-zA-Z0-9.-]+$/.test(config.host)
    || !Number.isInteger(config.port) || config.port < 1 || config.port > 65535
    || typeof config.password !== 'string' || !config.password || /[\r\n]/.test(config.password)
    || typeof config.usernameTemplate !== 'string'
    || config.usernameTemplate.split('{session}').length !== 2
    || /[\r\n:]/.test(config.usernameTemplate)
    || !Number.isInteger(config.ttlSeconds) || config.ttlSeconds < 120 || config.ttlSeconds > 7200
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

/** A template is supplied only after validating its syntax in the account UI. */
export async function allocateLease(config, { excludedEgress = [], maxAllocations = 2,
  deadlineEpochMs = Date.now() + 120_000, signal, sourceUrl, onProxyBytes } = {}) {
  validateConfig(config);
  if (![1, 2].includes(maxAllocations) || !Array.isArray(excludedEgress)) throw new SessionError('PROXY_CONFIG');
  const target = new URL(config.egressUrl);
  const probeAuthority = urlAuthority(target);
  const trackedAuthorities = new Set([probeAuthority]);
  if (sourceUrl) trackedAuthorities.add(urlAuthority(sourceUrl));
  let lastError = probeUnavailable();
  for (let allocation = 0; allocation < maxAllocations; allocation++) {
    if (signal?.aborted) throw new SessionError('SESSION_CANCELLED');
    if (deadlineEpochMs <= Date.now()) break;
    const upstream = new URL(`http://${config.host}:${config.port}`);
    upstream.username = config.usernameTemplate.replace('{session}', randomBytes(4).toString('hex'));
    upstream.password = config.password;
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
      lastError = error instanceof SessionError ? error : probeUnavailable();
      if (!proxyCanRetry(lastError)) throw lastError;
    }
  }
  throw lastError;
}
