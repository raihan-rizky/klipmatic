import { createServer, request } from 'node:http';
import { get, Agent } from 'node:https';
import { connect } from 'node:net';
const key = 'test-only-fingerprint-key-32-bytes';

export async function through(proxyUrl, target) {
  return new Promise((resolve, reject) => {
    const proxy = new URL(proxyUrl);
    const req = request({ hostname: proxy.hostname, port: proxy.port, path: target,
      headers: { host: new URL(target).host }, timeout: 2000 }, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('timeout', () => req.destroy(new Error('test request timeout')));
    req.on('error', reject);
    req.end();
  });
}

export async function throughTunnel(proxyUrl, target) {
  const agent = new Agent({ proxyEnv: { HTTPS_PROXY: proxyUrl, NO_PROXY: '' } });
  try {
    await new Promise((resolve, reject) => {
      const req = get(target, { agent, signal: AbortSignal.timeout(2000) }, res => {
        res.on('end', resolve);
        res.on('error', reject);
        res.resume();
      });
      req.on('error', reject);
    });
  } finally { agent.destroy(); }
}

export async function upstream(t, { fixedIp, status = 200, unstable = false, sessionLength, delayMs = 0,
  connectStatus, connectRetryAfter, stallConnect = false, unavailableLeases = 0, tunnel = false } = {}) {
  const usernames = new Map();
  const originHeaders = [];
  const tunnelHeaders = [];
  const stalledSockets = new Set();
  const origin = createServer((req, res) => {
    originHeaders.push(req.headers);
    res.end('media bytes');
  });
  await new Promise(resolve => origin.listen(0, '127.0.0.1', resolve));
  let probes = 0;
  const proxy = createServer((req, res) => {
    const auth = Buffer.from((req.headers['proxy-authorization'] ?? '').slice(6), 'base64').toString();
    const username = auth.split(':')[0];
    if (!usernames.has(username)) usernames.set(username, `203.0.113.${usernames.size + 1}`);
    if (sessionLength && !new RegExp(`^test-[a-zA-Z0-9]{${sessionLength}}$`).test(username)) {
      res.writeHead(407); res.end('unsupported session syntax'); return;
    }
    if (status !== 200) { res.writeHead(status); res.end('denied'); return; }
    if (new URL(req.url).pathname === '/egress') {
      if (usernames.size <= unavailableLeases) { res.writeHead(503); res.end(); return; }
      probes++;
      res.setHeader('Content-Type', 'application/json');
      const body = JSON.stringify({ ip: unstable ? `203.0.113.${probes}` : fixedIp ?? usernames.get(username) });
      if (delayMs) setTimeout(() => res.end(body), delayMs); else res.end(body);
      return;
    }
    // Forward exactly what the relay sent: a leaked auth header reaches the origin.
    const forwarded = request(req.url, { headers: req.headers }, response => {
      res.writeHead(response.statusCode, response.headers);
      response.pipe(res);
    });
    forwarded.on('error', () => { res.writeHead(502); res.end(); });
    req.pipe(forwarded);
  });
  if (connectStatus || stallConnect) proxy.on('connect', (req, socket) => {
    tunnelHeaders.push(req.headers);
    const username = Buffer.from((req.headers['proxy-authorization'] ?? '').slice(6), 'base64').toString().split(':')[0];
    if (!usernames.has(username)) usernames.set(username, `203.0.113.${usernames.size + 1}`);
    if (stallConnect) {
      stalledSockets.add(socket);
      socket.once('close', () => stalledSockets.delete(socket));
      return;
    }
    const retry = connectRetryAfter ? `Retry-After: ${connectRetryAfter}\r\n` : '';
    socket.end(`HTTP/1.1 ${connectStatus} Proxy response\r\n${retry}Connection: close\r\nContent-Length: 0\r\n\r\n`);
  });
  if (tunnel) proxy.on('connect', (req, socket, head) => {
    tunnelHeaders.push(req.headers);
    const target = new URL(`http://${req.url}`);
    const remote = connect(Number(target.port), target.hostname, () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) remote.write(head);
      socket.pipe(remote).pipe(socket);
    });
    remote.on('error', () => socket.destroy());
    socket.on('error', () => remote.destroy());
  });
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    for (const socket of stalledSockets) socket.destroy();
    for (const server of [proxy, origin]) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  });
  return {
    usernames, originHeaders, tunnelHeaders,
    config: { host: '127.0.0.1', port: proxy.address().port,
      usernameTemplate: 'test-{session}', password: 'test-private-password', ttlSeconds: 600,
      fingerprintKey: key, egressUrl: `http://127.0.0.1:${origin.address().port}/egress` },
    mediaUrl: `http://127.0.0.1:${origin.address().port}/media`,
  };
}
