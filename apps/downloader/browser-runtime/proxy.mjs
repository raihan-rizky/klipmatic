import { createHmac, randomBytes } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { Server, RequestError } from 'proxy-chain';

// Only stable, secret-free categories cross the runtime boundary.
export class SessionError extends Error {
  constructor(category, httpStatus = null, retryAfterEpochMs = null) {
    super(category);
    this.name = 'SessionError';
    this.category = category;
    this.httpStatus = httpStatus;
    this.retryAfterEpochMs = typeof retryAfterEpochMs === 'number' && Number.isFinite(retryAfterEpochMs)
      && retryAfterEpochMs > 0 ? retryAfterEpochMs : null;
  }
}

export function validateConfig(config) {
  if (!config || typeof config.host !== 'string' || !/^[a-zA-Z0-9.-]+$/.test(config.host)
    || !Number.isInteger(config.port) || config.port < 1 || config.port > 65535
    || typeof config.password !== 'string' || !config.password || /[\r\n]/.test(config.password)
    || typeof config.usernameTemplate !== 'string'
    || config.usernameTemplate.split('{session}').length !== 2
    || /[\r\n:]/.test(config.usernameTemplate)
    || !Number.isInteger(config.ttlSeconds) || config.ttlSeconds < 120 || config.ttlSeconds > 7200
    || typeof config.fingerprintKey !== 'string' || config.fingerprintKey.length < 32) {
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

async function readEgress(url, proxyUrl, timeoutMs, signal) {
  const transport = url.startsWith('https:') ? https : http;
  // Node 24 supports explicit per-agent proxy configuration. Never mutate the
  // process environment: internal database/storage requests use another route.
  const agent = new transport.Agent({ proxyEnv: {
    HTTP_PROXY: proxyUrl, HTTPS_PROXY: proxyUrl, NO_PROXY: '',
    http_proxy: proxyUrl, https_proxy: proxyUrl, no_proxy: '',
  } });
  try {
    return await new Promise((resolve, reject) => {
      const req = transport.get(url, { agent, signal, timeout: timeoutMs, headers: { accept: 'application/json' } }, res => {
        if (res.statusCode !== 200) {
          res.resume();
          const authFailure = [407, 597].includes(res.statusCode);
          reject(new SessionError(authFailure ? 'PROXY_AUTH' : 'PROXY_UNAVAILABLE', authFailure ? 407 : res.statusCode));
          return;
        }
        let body = '';
        res.on('data', chunk => {
          body += chunk;
          if (Buffer.byteLength(body) > 4096) req.destroy(new SessionError('PROXY_UNAVAILABLE'));
        });
        res.on('error', () => reject(new SessionError('PROXY_UNAVAILABLE')));
        res.on('end', () => {
          try {
            const ip = JSON.parse(body).ip;
            if (typeof ip !== 'string' || !isIP(ip)) throw new Error();
            resolve(ip);
          } catch { reject(new SessionError('PROXY_UNAVAILABLE')); }
        });
      });
      const deadline = setTimeout(() => req.destroy(new SessionError('PROXY_UNAVAILABLE')), timeoutMs);
      req.on('close', () => clearTimeout(deadline));
      req.on('timeout', () => req.destroy(new SessionError('PROXY_UNAVAILABLE')));
      req.on('error', error => {
        if (signal?.aborted) return reject(new SessionError('SESSION_CANCELLED'));
        if (error instanceof SessionError) return reject(error);
        if (error.code === 'ERR_PROXY_TUNNEL' && [407, 597].includes(error.statusCode)) {
          return reject(new SessionError('PROXY_AUTH', 407));
        }
        reject(new SessionError('PROXY_UNAVAILABLE'));
      });
    });
  } finally { agent.destroy(); }
}

/** A template is supplied only after validating its syntax in the account UI. */
export async function allocateLease(config, { excludedEgress = [], maxAllocations = 2,
  deadlineEpochMs = Date.now() + 120_000, signal } = {}) {
  validateConfig(config);
  if (![1, 2].includes(maxAllocations) || !Array.isArray(excludedEgress)) throw new SessionError('PROXY_CONFIG');
  for (let allocation = 0; allocation < maxAllocations; allocation++) {
    if (signal?.aborted) throw new SessionError('SESSION_CANCELLED');
    if (deadlineEpochMs <= Date.now()) break;
    const upstream = new URL(`http://${config.host}:${config.port}`);
    upstream.username = config.usernameTemplate.replace('{session}', randomBytes(4).toString('hex'));
    upstream.password = config.password;
    const traffic = { upstreamRxBytes: 0, upstreamTxBytes: 0, blockedMediaConnections: 0 };
    const relay = new Server({ host: '127.0.0.1', port: 0, verbose: false,
      prepareRequestFunction: ({ hostname }) => {
        const host = hostname.toLowerCase().replace(/\.$/, '');
        // Source pages may autoplay even when the player is paused. Keep bulk
        // YouTube media off the paid relay; manifests remain source metadata.
        if ((host === 'googlevideo.com' || host.endsWith('.googlevideo.com'))
          && host !== 'manifest.googlevideo.com') {
          traffic.blockedMediaConnections++;
          throw new RequestError('Media transfer requires a direct connection', 403);
        }
        return { upstreamProxyUrl: upstream.href };
      } });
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
      await relay.close(true);
    })();
    try {
      await relay.listen();
      const proxyUrl = `http://127.0.0.1:${relay.port}`;
      const expiresAt = Date.now() + config.ttlSeconds * 1000;
      const probe = (deadline = expiresAt) => readEgress(config.egressUrl, proxyUrl,
        Math.max(1, Math.min(10_000, deadline - Date.now(), expiresAt - Date.now())), signal);
      const fingerprint = egressFingerprint(await probe(deadlineEpochMs), config.fingerprintKey);
      if (excludedEgress.includes(fingerprint)) { await close(); continue; }
      expiryTimer = setTimeout(() => { void close(); }, expiresAt - Date.now());
      expiryTimer.unref();
      return {
        fingerprint, expiresAt, proxyUrl, close, metrics,
        async verify() {
          try {
            if (closed || Date.now() >= expiresAt
              || egressFingerprint(await probe(), config.fingerprintKey) !== fingerprint) {
              throw new SessionError('PROXY_UNAVAILABLE');
            }
          } catch (error) { await close(); throw error; }
        },
      };
    } catch (error) {
      await close();
      if (error instanceof SessionError && ['PROXY_AUTH', 'SESSION_CANCELLED'].includes(error.category)) throw error;
    }
  }
  throw new SessionError('PROXY_UNAVAILABLE');
}
