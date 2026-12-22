import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:net';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { allocateFromProvider, configured711Proxy } from '../allocator.mjs';
import { ProxyTransportFailure, sessionDiagnostic } from '../proxy.mjs';

const approved = {
  provider: '711proxy',
  endpoint: 'https://allocator.invalid/lease',
  token: 'allocator-fixture-token',
  proxyOrigin: 'https://relay.invalid:8443',
  ttlSeconds: 600,
};
const reply = 'https://sticky-user:sticky-fixture-pass@relay.invalid:8443';
const plan = () => ({ deadlineEpochMs: Date.now() + 20_000 });

const whitelist = {
  enabled: true, provider: '711proxy', ttlSeconds: 1800, gatewayIps: ['8.8.4.4'],
};

test('whitelist allocation matches the sticky Asia dashboard GET without any credentials', async () => {
  const entry = configured711Proxy(whitelist);
  const started = Date.now();
  let sent;
  const route = await allocateFromProvider(entry, {
    ...plan(),
    request(endpoint, options, receive) {
      sent = { url: endpoint.href, method: options.method, headers: options.headers };
      return issuer(200, { 'content-type': 'text/plain' }, '8.8.4.4:45678\r\n')(endpoint, options, receive);
    },
  });
  assert.deepEqual(sent, {
    url: 'http://as.rotgbapi.trustsource.live:8089/gen?zone=custom&ptype=1&count=1&proto=http&stype=text'
      + '&split=\\r\\n&sessType=sticky&sessTime=30',
    method: 'GET', headers: { accept: 'text/plain' },
  });
  assert.equal(route.proxy.href, 'http://8.8.4.4:45678/');
  assert.ok(route.expiresAt >= started + 1800_000 && route.expiresAt <= Date.now() + 1800_000);
});

test('whitelist requires explicit public gateway pins and the dashboard duration range', () => {
  for (const ttlSeconds of [300, 10800]) {
    assert.equal(configured711Proxy({ ...whitelist, ttlSeconds }).ttlSeconds, ttlSeconds);
  }
  for (const extra of [{ ttlSeconds: 299 }, { ttlSeconds: 301 }, { ttlSeconds: 10860 },
    { endpoint: 'http://other.invalid' }, { token: 'secret' }, { gatewayIps: [] }, { gatewayIps: undefined },
    ...['localhost', '127.0.0.1', '10.1.1.1', '100.64.0.1', '169.254.169.254', '172.31.0.1', '192.168.0.1',
      '192.0.2.10', '198.18.0.1', '224.0.0.1', '0.0.0.0', '01.2.3.4', '127.1', '::1', '8.8.4.4/0']
      .map(ip => ({ gatewayIps: [ip] }))]) {
    assert.throws(() => configured711Proxy({ ...whitelist, ...extra }), { category: 'PROXY_CONFIG' });
  }
});

test('whitelist accepts exactly one canonical pinned IP and unprivileged port', async () => {
  const entry = configured711Proxy(whitelist);
  for (const line of ['8.8.8.8:45678', '8.8.4.4:80', '8.8.4.4:65536', '8.8.4.4:01024', '8.8.4.4:1234/',
    '8.8.4.4:1234\n8.8.4.4:1234', '8.8.4.4:1234\n\n', '8.8.4.4:1234@127.0.0.1:8080', 'http://8.8.4.4:1234',
    '127.0.0.1:45678', 'secret@8.8.4.4:1234', '8.8.4.4:1234?data', 'error']) {
    await assert.rejects(allocateFromProvider(entry, {
      ...plan(), request: issuer(200, { 'content-type': 'text/plain' }, line),
    }), { category: 'PROXY_UNAVAILABLE', responseFrom: 'proxy' });
  }
});

function issuer(statusCode, headers, body = '') {
  return (_endpoint, options, receive) => {
    const req = new EventEmitter();
    req.destroy = () => {};
    req.end = () => queueMicrotask(() => {
      const response = Readable.from([Buffer.from(body)]);
      Object.assign(response, { statusCode, headers });
      receive(response);
    });
    assert.ok(options.signal);
    return req;
  };
}

test('allocator configuration rejects plaintext or credential-bearing locations before touching the transport', () => {
  for (const override of [
    { endpoint: 'http://allocator.invalid/lease' }, { endpoint: 'https://secret@allocator.invalid/lease' },
    { endpoint: 'https://allocator.invalid/lease?credential=secret' }, { endpoint: 'https://@allocator.invalid/lease' },
    { proxyOrigin: 'http://relay.invalid:8443' }, { proxyOrigin: 'https://relay.invalid:8443/other' },
    { ttlSeconds: 90 }, { token: 'unsafe\r\nX-Other: data' },
  ]) {
    assert.throws(() => configured711Proxy({ ...approved, ...override }), { category: 'PROXY_CONFIG' });
  }
  assert.throws(() => configured711Proxy([approved, approved]), { category: 'PROXY_CONFIG' });
  assert.throws(() => configured711Proxy({ ...approved, provider: 'other' }), { category: 'PROXY_CONFIG' });
  assert.throws(() => configured711Proxy({ ...approved, endpoint: 'https://allocator.invalid/' }),
    { category: 'PROXY_CONFIG' });
});

test('allocator sends only header credentials over certificate-verified HTTPS and accepts one approved sticky endpoint', async () => {
  const entry = configured711Proxy(approved);
  const began = Date.now();
  const request = issuer(200, { 'content-type': 'text/plain; charset=UTF-8' }, reply + '\r\n');
  const allocation = await allocateFromProvider(entry, {
    ...plan(),
    request(endpoint, options, receive) {
      assert.equal(endpoint.href, approved.endpoint);
      assert.equal(options.method, 'POST');
      assert.equal(options.minVersion, 'TLSv1.2');
      assert.equal(options.rejectUnauthorized, true);
      assert.equal(options.agent, false);
      assert.deepEqual(options.headers, {
        accept: 'text/plain', authorization: 'Bearer allocator-fixture-token', 'content-length': '0',
      });
      return request(endpoint, options, receive);
    },
  });
  assert.equal(allocation.proxy.origin, approved.proxyOrigin);
  assert.equal(allocation.proxy.username, 'sticky-user');
  assert.ok(allocation.expiresAt >= began + 600_000);
});

for (const [description, mime, body] of [
  ['overlong', 'text/plain', 'X'.repeat(2050)],
  ['two responses', 'text/plain', reply + '\n' + reply],
  ['plaintext proxy', 'text/plain', reply.replace('https:', 'http:')],
  ['unapproved host', 'text/plain', reply.replace('relay.invalid', 'other.invalid')],
  ['unapproved port', 'text/plain', reply.replace('8443', '8444')],
  ['encoded auth', 'text/plain', reply.replace('sticky-user', 'sticky%3Auser')],
  ['userinfo missing', 'text/plain', 'https://relay.invalid:8443'],
  ['trailing URL data', 'text/plain', reply + '?source=fixture'],
  ['HTML', 'text/html', reply],
]) {
  test('allocator refuses ' + description + ' without exposing its body', async () => {
    const entry = configured711Proxy(approved);
    await assert.rejects(allocateFromProvider(entry, {
      ...plan(), request: issuer(200, { 'content-type': mime }, body),
    }), error => {
      assert.equal(error.category, 'PROXY_UNAVAILABLE');
      assert.equal(error instanceof ProxyTransportFailure, false);
      assert.doesNotMatch(JSON.stringify(sessionDiagnostic(error)), /sticky-fixture-pass|relay\.invalid|allocator-fixture-token/);
      return true;
    });
  });
}

test('allocator does not follow redirects or classify permission refusals as network outages', async () => {
  const entry = configured711Proxy(approved);
  for (const status of [302, 401, 403, 404, 407]) {
    let contacted = 0;
    await assert.rejects(allocateFromProvider(entry, { ...plan(),
      request(...args) {
        contacted++;
        return issuer(status, { location: 'https://other.invalid/lease' })(...args);
      },
    }), error => {
      assert.equal(error.httpStatus, status);
      assert.equal(error instanceof ProxyTransportFailure, false);
      return true;
    });
    assert.equal(contacted, 1);
  }
});

test('an allocator HTTP error without documented allocation provenance cannot select another route', async () => {
  const entry = configured711Proxy(approved);
  await assert.rejects(allocateFromProvider(entry, {
    ...plan(), request: issuer(503, { 'content-type': 'text/html' }, '<html>Challenge</html>'),
  }), error => {
    assert.equal(error.httpStatus, 503);
    assert.equal(error instanceof ProxyTransportFailure, false);
    return true;
  });
});

test('a listener without TLS receives a TLS handshake and no HTTP credentials', async t => {
  let record;
  const plain = createServer(socket => socket.once('data', data => {
    record = data;
    socket.end('HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n');
  }));
  await new Promise(resolve => plain.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => plain.close(resolve)));
  const entry = configured711Proxy({ ...approved, endpoint: 'https://127.0.0.1:' + plain.address().port + '/lease' });
  await assert.rejects(allocateFromProvider(entry, plan()), error => {
    assert.equal(error.category, 'PROXY_UNAVAILABLE');
    assert.equal(error instanceof ProxyTransportFailure, false);
    return true;
  });
  assert.equal(record?.[0], 0x16);
  assert.equal(record.includes(Buffer.from(approved.token)), false);
  assert.equal(record.includes(Buffer.from('POST /lease')), false);
});

for (const status of [429, 503]) {
  test('allocator preserves Retry-After on HTTP ' + status, async () => {
    const entry = configured711Proxy(approved);
    const started = Date.now();
    await assert.rejects(allocateFromProvider(entry, {
      ...plan(), request: issuer(status, { 'retry-after': '600' }),
    }), error => {
      assert.equal(error.httpStatus, status);
      assert.equal(error instanceof ProxyTransportFailure, false);
      assert.ok(error.retryAfterEpochMs >= started + 600_000);
      return true;
    });
  });
}

test('a failed 711Proxy transport produces a redacted error', async () => {
  const entry = configured711Proxy(approved);
  for (const code of ['ENOTFOUND', 'ECONNREFUSED', 'ERR_TLS_CERT_ALTNAME_INVALID', 'ECONNRESET', 'ETIMEDOUT']) {
    await assert.rejects(allocateFromProvider(entry, { ...plan(),
      request() { throw Object.assign(new Error('fixture-private diagnostic'), { code }); },
    }), error => {
      assert.equal(error.category, 'PROXY_UNAVAILABLE');
      assert.equal(error instanceof ProxyTransportFailure, false);
      assert.doesNotMatch(error.message, /fixture-private/);
      return true;
    });
  }
});

test('cancelling a pending allocator request refuses another route', async () => {
  const entry = configured711Proxy(approved);
  const controller = new AbortController();
  let destroyed = false;
  const awaiting = allocateFromProvider(entry, {
    ...plan(), signal: controller.signal,
    request(_endpoint, options) {
      const req = new EventEmitter();
      req.destroy = () => { destroyed = true; };
      req.end = () => options.signal.addEventListener('abort', () =>
        req.emit('error', new Error('aborted')), { once: true });
      return req;
    },
  });
  controller.abort();
  await assert.rejects(awaiting, { category: 'SESSION_CANCELLED' });
  assert.equal(destroyed, true);
});
