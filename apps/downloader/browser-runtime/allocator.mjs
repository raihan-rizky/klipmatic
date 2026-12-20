import { lookup } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { publicIPv4, retryAfterEpoch, SessionError, validate711Settings } from './proxy.mjs';

const maxResponseBytes = 2048;

// IP whitelist authentication. Only a duration from the private configuration
// goes into the dashboard URL. The response travels over plaintext HTTP.
const stickyAsia = 'http://as.rotgbapi.trustsource.live:8089/gen?zone=custom&ptype=1&count=1'
  + '&proto=http&stype=text&split=\\r\\n&sessType=sticky&sessTime=';

function lookupPublic(host, _options, callback) {
  lookup(host, { family: 4 }, (error, address) => {
    if (error || !publicIPv4(address)) return callback(invalidAllocation());
    callback(null, address, 4);
  });
}

export function primary711Proxy({ provider, ttlSeconds, gatewayIps }) {
  return configured711Proxy({ provider, ttlSeconds, gatewayIps, enabled: true });
}

export function workerStandby(config) {
  const entry = config.fallback711Proxy;
  if (entry?.enabled === undefined || entry.enabled === false) return null;
  if (entry.enabled !== true || !config.egressUrl?.startsWith('https://')) throw new SessionError('PROXY_CONFIG');
  return configured711Proxy(entry);
}

function httpsLocation(raw) {
  if (typeof raw !== 'string' || raw.length > maxResponseBytes || !/^https:\/\/[a-z0-9.-]/i.test(raw)
      || /[\x00-\x20\x7f\\?#@]/.test(raw)) {
    throw new SessionError('PROXY_CONFIG');
  }
  let url;
  try { url = new URL(raw); } catch { throw new SessionError('PROXY_CONFIG'); }
  if (url.username || url.password || !/^[a-z0-9.-]+$/i.test(url.hostname)) {
    throw new SessionError('PROXY_CONFIG');
  }
  return url;
}

export function configured711Proxy(entry) {
  if (Array.isArray(entry) || entry?.provider !== '711proxy') {
    throw new SessionError('PROXY_CONFIG');
  }
  if (entry.enabled === true) {
    const { ttlSeconds, gatewayIps } = entry;
    validate711Settings(entry);
    if (Object.keys(entry).some(key => !['provider', 'enabled', 'ttlSeconds', 'gatewayIps'].includes(key))) {
      throw new SessionError('PROXY_CONFIG');
    }
    return { endpoint: new URL(stickyAsia + ttlSeconds / 60), ttlSeconds, gatewayIps: new Set(gatewayIps) };
  }
  // The authenticated HTTPS test contract requires an injected transport in startSession.
  const endpoint = httpsLocation(entry.endpoint);
  const proxy = httpsLocation(entry.proxyOrigin);
  if (proxy.pathname !== '/' || endpoint.pathname === '/'
    || typeof entry.token !== 'string' || !/^[\w.~+/-]{1,256}={0,2}$/.test(entry.token)
    || !Number.isInteger(entry.ttlSeconds) || entry.ttlSeconds < 120 || entry.ttlSeconds > 7200) {
    throw new SessionError('PROXY_CONFIG');
  }
  return { endpoint, token: entry.token, proxyOrigin: proxy.origin, ttlSeconds: entry.ttlSeconds };
}

function invalidAllocation() {
  return new SessionError('PROXY_UNAVAILABLE', null, null, 'proxy');
}

function locationFromText(body, { proxyOrigin, gatewayIps }) {
  const line = body.toString('utf8').replace(/\r?\n$/, '');
  if (gatewayIps) {
    const match = /^([\d.]+):([1-9]\d{3,4})$/.exec(line);
    if (!match || !gatewayIps.has(match[1]) || Number(match[2]) < 1024 || Number(match[2]) > 65535) {
      throw invalidAllocation();
    }
    return new URL('http://' + line);
  }
  if (!/^https:\/\/[a-z0-9._~-]+:[a-z0-9._~-]+@[a-z0-9.-]+(?::[1-9]\d{0,4})?\/?$/i.test(line)) {
    throw invalidAllocation();
  }
  let proxy;
  try { proxy = new URL(line); } catch { throw invalidAllocation(); }
  if (proxy.origin !== proxyOrigin || proxy.protocol !== 'https:') throw invalidAllocation();
  return proxy;
}

function allocatorHttpError(status, headers) {
  // Without a provider contract, an HTTP error cannot prove whether a lease
  // was allocated or whether the service rejected the request.
  return new SessionError([401, 403, 407].includes(status) ? 'PROXY_AUTH' : 'PROXY_UNAVAILABLE',
    status, retryAfterEpoch(headers['retry-after']), 'proxy');
}

export async function allocateFromProvider(allocator, { deadlineEpochMs, signal, request }) {
  const started = Date.now();
  const remaining = Math.min(8000, deadlineEpochMs - started);
  if (signal?.aborted) throw new SessionError('SESSION_CANCELLED');
  if (remaining <= 0) throw invalidAllocation();
  const timeout = AbortSignal.timeout(remaining);
  const life = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let req;
  try {
    const proxy = await new Promise((resolve, reject) => {
      const options = allocator.gatewayIps ? {
        method: 'GET', agent: false, signal: life, headers: { accept: 'text/plain' },
        family: 4, lookup: lookupPublic,
      } : {
        method: 'POST', agent: false, minVersion: 'TLSv1.2', rejectUnauthorized: true, signal: life,
        headers: { accept: 'text/plain', authorization: 'Bearer ' + allocator.token, 'content-length': '0' },
      };
      const send = request ?? (allocator.gatewayIps ? http.request : https.request);
      req = send(allocator.endpoint, options, response => {
        if (response.statusCode !== 200) {
          response.destroy();
          reject(allocatorHttpError(response.statusCode, response.headers));
          return;
        }
        const mime = response.headers['content-type'];
        if (typeof mime !== 'string' || !/^text\/plain(?:\s*;\s*charset=(?:utf-8|"utf-8"))?$/i.test(mime)) {
          response.destroy();
          reject(invalidAllocation());
          return;
        }
        const parts = [];
        let bytes = 0;
        response.on('data', chunk => {
          bytes += chunk.length;
          if (bytes <= maxResponseBytes) parts.push(chunk);
          else {
            response.destroy();
            reject(invalidAllocation());
          }
        });
        response.once('aborted', () => reject(invalidAllocation()));
        response.once('error', () => reject(invalidAllocation()));
        response.once('end', () => {
          try { resolve(locationFromText(Buffer.concat(parts), allocator)); }
          catch { reject(invalidAllocation()); }
        });
      });
      req.on('error', reject);
      req.end();
    });
    return { proxy, expiresAt: started + allocator.ttlSeconds * 1000 };
  } catch (error) {
    if (signal?.aborted) throw new SessionError('SESSION_CANCELLED');
    if (error instanceof SessionError) throw error;
    throw invalidAllocation();
  } finally {
    req?.destroy();
  }
}
