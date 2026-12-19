import https from 'node:https';
import { ProxyTransportFailure, retryAfterEpoch, SessionError } from './proxy.mjs';

const maxResponseBytes = 2048;
const preConnectErrors = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH']);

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

export function configuredAllocators(config) {
  if (!Array.isArray(config) || config.length === 0 || config.length > 2) {
    throw new SessionError('PROXY_CONFIG');
  }
  const entries = new Set();
  return config.map(entry => {
    const endpoint = httpsLocation(entry?.endpoint);
    const proxy = httpsLocation(entry?.proxyOrigin);
    if (proxy.pathname !== '/' || endpoint.pathname === '/' || entries.has(endpoint.href)
        || typeof entry.token !== 'string' || !/^[\w.~+/-]{1,256}={0,2}$/.test(entry.token)
        || !Number.isInteger(entry.ttlSeconds) || entry.ttlSeconds < 120 || entry.ttlSeconds > 7200) {
      throw new SessionError('PROXY_CONFIG');
    }
    entries.add(endpoint.href);
    return { endpoint, token: entry.token, proxyOrigin: proxy.origin, ttlSeconds: entry.ttlSeconds };
  });
}

function invalidAllocation() {
  return new SessionError('PROXY_UNAVAILABLE', null, null, 'proxy');
}

function locationFromText(body, proxyOrigin) {
  const line = body.toString('utf8').replace(/\r?\n$/, '');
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

export async function allocateFromProvider(allocator, { deadlineEpochMs, signal, request = https.request }) {
  const started = Date.now();
  const remaining = Math.min(8000, deadlineEpochMs - started);
  if (signal?.aborted) throw new SessionError('SESSION_CANCELLED');
  if (remaining <= 0) throw invalidAllocation();
  const timeout = AbortSignal.timeout(remaining);
  const life = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let secureConnected = false;
  let req;
  try {
    const proxy = await new Promise((resolve, reject) => {
      const options = {
        method: 'POST', agent: false, minVersion: 'TLSv1.2', rejectUnauthorized: true, signal: life,
        headers: { accept: 'text/plain', authorization: 'Bearer ' + allocator.token, 'content-length': '0' },
      };
      req = request(allocator.endpoint, options, response => {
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
          try { resolve(locationFromText(Buffer.concat(parts), allocator.proxyOrigin)); }
          catch { reject(invalidAllocation()); }
        });
      });
      req.on('socket', socket => {
        socket.once('secureConnect', () => { secureConnected = true; });
      });
      req.on('error', reject);
      req.end();
    });
    return { proxy, expiresAt: started + allocator.ttlSeconds * 1000 };
  } catch (error) {
    if (signal?.aborted) throw new SessionError('SESSION_CANCELLED');
    if (error instanceof SessionError) throw error;
    if (!secureConnected && !life.aborted && preConnectErrors.has(error?.code)) throw new ProxyTransportFailure();
    throw invalidAllocation();
  } finally {
    req?.destroy();
  }
}
