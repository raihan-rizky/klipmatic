import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { getGlobalDispatcher, setGlobalDispatcher, ProxyAgent } from 'undici';

test('media transfer closes source access first and bypasses a configured global proxy', async t => {
  const { probeResolvedMedia } = await import('../verify-media.mjs');
  let closed = false, proxyRequests = 0, mediaRequests = 0;
  const origin = createServer((req, res) => {
    mediaRequests++;
    if (!closed) { res.writeHead(409); return res.end(); }
    assert.equal(req.headers['proxy-authorization'], undefined);
    assert.equal(req.headers['user-agent'], 'source-session-ua');
    assert.equal(req.headers.range, 'bytes=0-65535');
    res.writeHead(206, { 'content-type': 'audio/mp4' });
    res.end(Buffer.alloc(128, 7));
  });
  const proxy = createServer((req, res) => { proxyRequests++; res.writeHead(502); res.end(); });
  proxy.on('connect', (req, socket) => { proxyRequests++; socket.end('HTTP/1.1 502 Blocked\r\n\r\n'); });
  for (const server of [origin, proxy]) await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const previous = getGlobalDispatcher();
  const globalProxy = new ProxyAgent(`http://127.0.0.1:${proxy.address().port}`);
  setGlobalDispatcher(globalProxy);
  t.after(async () => {
    setGlobalDispatcher(previous); await globalProxy.destroy();
    for (const server of [origin, proxy]) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  });
  const session = { close: async () => { closed = true; } };
  const result = await probeResolvedMedia(session, async () => ({
    url: `http://127.0.0.1:${origin.address().port}/file?temporary-token=not-for-logs`,
    headers: { 'user-agent': 'source-session-ua', 'proxy-authorization': 'must-not-leak' },
    expiresAt: Date.now() + 60_000,
  }));
  assert.equal(result.ok, true);
  assert.equal(result.transport, 'direct');
  assert.equal(result.sourceClosedBeforeMedia, true);
  assert.equal(result.bytes, 128);
  assert.equal(mediaRequests, 1);
  assert.equal(proxyRequests, 0);
  assert.equal(JSON.stringify(result).includes('temporary-token'), false);
});

test('resolution failure still closes the source and exposes no private error text', async () => {
  const { probeResolvedMedia } = await import('../verify-media.mjs');
  let closed = false;
  const result = await probeResolvedMedia({ close: async () => { closed = true; } }, async () => {
    throw new Error('https://private:user@example.invalid/signed?token=secret');
  });
  assert.equal(closed, true);
  assert.equal(result.ok, false);
  assert.equal(result.category, 'EXTRACTOR');
  assert.equal(result.requestStarted, false);
  assert.equal(JSON.stringify(result).includes('secret'), false);
});

test('403 on the direct connection is reported without a proxy transfer fallback', async t => {
  const { probeResolvedMedia } = await import('../verify-media.mjs');
  let requests = 0;
  const origin = createServer((req, res) => { requests++; res.writeHead(403); res.end(); });
  await new Promise(resolve => origin.listen(0, '127.0.0.1', resolve));
  t.after(async () => { origin.closeAllConnections(); await new Promise(resolve => origin.close(resolve)); });
  const result = await probeResolvedMedia({ close: async () => {} }, async () => ({
    url: `http://127.0.0.1:${origin.address().port}/file?ip=192.0.2.55&sparams=ip,expire`, headers: {}, expiresAt: Date.now() + 60_000,
  }));
  assert.equal(result.ok, false);
  assert.equal(result.httpStatus, 403);
  assert.equal(result.transport, 'direct');
  assert.equal(result.requestStarted, true);
  assert.equal(result.urlHasIpParameter, true);
  assert.equal(result.ipIncludedInSignature, true);
  assert.equal(JSON.stringify(result).includes('192.0.2.55'), false);
  assert.equal(requests, 1);
});

test('direct media follows a bounded same-origin CDN redirect after closing the source', async t => {
  const { probeResolvedMedia } = await import('../verify-media.mjs');
  let closed = false;
  const paths = [];
  const origin = createServer((req, res) => {
    paths.push(req.url);
    assert.equal(closed, true);
    assert.equal(req.headers.range, 'bytes=0-65535');
    if (req.url === '/redirect') {
      res.writeHead(302, { location: '/media?token=private-fixture' }); return res.end();
    }
    res.writeHead(206, { 'content-type': 'audio/mp4' }); res.end(Buffer.alloc(128));
  });
  await new Promise(resolve => origin.listen(0, '127.0.0.1', resolve));
  t.after(async () => { origin.closeAllConnections(); await new Promise(resolve => origin.close(resolve)); });
  const result = await probeResolvedMedia({ close: async () => { closed = true; } }, async () => ({
    url: `http://127.0.0.1:${origin.address().port}/redirect`, headers: {}, expiresAt: Date.now() + 60_000,
  }));
  assert.equal(result.ok, true);
  assert.deepEqual(paths, ['/redirect', '/media?token=private-fixture']);
  assert.deepEqual(result.redirects, [302]);
  assert.equal(JSON.stringify(result).includes('private-fixture'), false);
});

test('direct redirects cannot forward source credentials to an unrelated origin', async t => {
  const { probeResolvedMedia } = await import('../verify-media.mjs');
  let otherRequests = 0;
  const other = createServer((req, res) => { otherRequests++; res.end('must not be reached'); });
  await new Promise(resolve => other.listen(0, '127.0.0.1', resolve));
  const origin = createServer((req, res) => {
    res.writeHead(302, { location: `http://127.0.0.1:${other.address().port}/steal` }); res.end();
  });
  await new Promise(resolve => origin.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    for (const server of [origin, other]) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  });
  const result = await probeResolvedMedia({ close: async () => {} }, async () => ({
    url: `http://127.0.0.1:${origin.address().port}/redirect`,
    headers: { authorization: 'Bearer private', cookie: 'private=cookie' }, expiresAt: Date.now() + 60_000,
  }));
  assert.equal(result.category, 'DIRECT_MEDIA_REDIRECT');
  assert.equal(otherRequests, 0);
});

test('direct CDN redirect loops stop without creating another source session', async t => {
  const { probeResolvedMedia } = await import('../verify-media.mjs');
  let requests = 0, closures = 0;
  const origin = createServer((req, res) => { requests++; res.writeHead(302, { location: '/loop' }); res.end(); });
  await new Promise(resolve => origin.listen(0, '127.0.0.1', resolve));
  t.after(async () => { origin.closeAllConnections(); await new Promise(resolve => origin.close(resolve)); });
  const result = await probeResolvedMedia({ close: async () => { closures++; } }, async () => ({
    url: `http://127.0.0.1:${origin.address().port}/loop`, headers: {}, expiresAt: Date.now() + 60_000,
  }));
  assert.equal(result.category, 'DIRECT_MEDIA_REDIRECT');
  assert.equal(requests, 4);
  assert.equal(closures, 1);
});
