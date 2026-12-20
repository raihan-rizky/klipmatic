import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { connect } from 'node:net';

const key = 'test-only-fingerprint-key-32-bytes';
const fingerprint = ip => createHmac('sha256', key).update(ip).digest('hex');

import { through, upstream } from './fixtures.mjs';

test('fresh lease per attempt excludes the prior egress and closes its relay', async t => {
  const { allocateLease } = await import('../proxy.mjs');
  const server = await upstream(t);
  const first = await allocateLease(server.config, { excludedEgress: [], maxAllocations: 2 });
  t.after(() => first.close());
  const second = await allocateLease(server.config, { excludedEgress: [first.fingerprint], maxAllocations: 2 });
  t.after(() => second.close());
  assert.notEqual(first.fingerprint, second.fingerprint);
  assert.equal(server.usernames.size, 2);
  assert.equal(new URL(first.proxyUrl).hostname, '127.0.0.1');
  assert.ok(first.expiresAt > Date.now() + 500_000);
  const endpoint = first.proxyUrl;
  await first.close();
  await assert.rejects(through(endpoint, server.mediaUrl), { code: 'ECONNREFUSED' });
});

test('proxy authorization stays on CONNECT and never reaches the tunneled origin', async t => {
  const { allocateLease } = await import('../proxy.mjs');
  const fixture = await upstream(t, { tunnel: true });
  const lease = await allocateLease(fixture.config);
  t.after(() => lease.close());
  const relay = new URL(lease.proxyUrl), origin = new URL(fixture.mediaUrl);
  const response = await new Promise((resolve, reject) => {
    const socket = connect(Number(relay.port), relay.hostname);
    let established = false, received = '';
    socket.on('error', reject);
    socket.setTimeout(3000, () => socket.destroy(new Error('tunnel timeout')));
    socket.on('connect', () => socket.write(`CONNECT ${origin.host} HTTP/1.1\r\nHost: ${origin.host}\r\n\r\n`));
    socket.on('data', data => {
      received += data;
      if (!established && received.includes('\r\n\r\n')) {
        if (!received.startsWith('HTTP/1.1 200')) return socket.destroy(new Error('CONNECT failed'));
        established = true; received = '';
        socket.write(`GET /media HTTP/1.1\r\nHost: ${origin.host}\r\nConnection: close\r\n\r\n`);
      }
    });
    socket.on('end', () => resolve(received));
  });
  assert.match(response, /media bytes/);
  assert.equal(fixture.tunnelHeaders.length, 1);
  assert.match(fixture.tunnelHeaders[0]['proxy-authorization'], /^Basic /);
  assert.equal(fixture.originHeaders.length, 1);
  assert.equal(fixture.originHeaders[0]['proxy-authorization'], undefined);
});

test('reports upstream bytes once per closed relay including discarded allocations', async t => {
  const { allocateLease } = await import('../proxy.mjs');
  const server = await upstream(t, { fixedIp: '203.0.113.9' });
  const totals = [];
  const onProxyBytes = bytes => totals.push(bytes);
  const lease = await allocateLease(server.config, { onProxyBytes });
  await lease.close();
  await lease.close();
  assert.equal(totals.length, 1);
  assert.equal(totals[0], lease.metrics().upstreamRxBytes + lease.metrics().upstreamTxBytes);
  await assert.rejects(allocateLease(server.config, { excludedEgress: [lease.fingerprint], onProxyBytes }),
    { category: 'PROXY_UNAVAILABLE' });
  assert.equal(totals.length, 2);
  assert.ok(totals.every(bytes => Number.isSafeInteger(bytes) && bytes > 0));
});

test('an excluded exit IP fails closed without another allocation', async t => {
  const { allocateLease } = await import('../proxy.mjs');
  const server = await upstream(t, { fixedIp: '203.0.113.9' });
  await assert.rejects(allocateLease(server.config,
    { excludedEgress: [fingerprint('203.0.113.9')], maxAllocations: 2 }),
  { category: 'PROXY_UNAVAILABLE' });
  assert.equal(server.usernames.size, 1);
});

test('proxy authentication failure stops after one allocation', async t => {
  const { allocateLease } = await import('../proxy.mjs');
  const server = await upstream(t, { status: 407 });
  await assert.rejects(allocateLease(server.config, { excludedEgress: [], maxAllocations: 2 }),
    { category: 'PROXY_AUTH', httpStatus: 407 });
  assert.equal(server.usernames.size, 1);
});

test('changed egress within an attempt invalidates the lease', async t => {
  const { allocateLease } = await import('../proxy.mjs');
  const server = await upstream(t, { unstable: true });
  const lease = await allocateLease(server.config, { excludedEgress: [], maxAllocations: 2 });
  t.after(() => lease.close());
  await assert.rejects(lease.verify(), { category: 'PROXY_UNAVAILABLE' });
  await assert.rejects(through(lease.proxyUrl, server.mediaUrl), { code: 'ECONNREFUSED' });
});

test('missing session marker is rejected before making a network request', async t => {
  const { allocateLease } = await import('../proxy.mjs');
  const server = await upstream(t);
  server.config.usernameTemplate = 'static-username';
  await assert.rejects(allocateLease(server.config, { excludedEgress: [], maxAllocations: 2 }),
    { category: 'PROXY_CONFIG' });
  assert.equal(server.usernames.size, 0);
});

test('lease IDs use the eight-character format verified in the provider generator', async t => {
  const { allocateLease } = await import('../proxy.mjs');
  const server = await upstream(t, { sessionLength: 8 });
  const lease = await allocateLease(server.config, { excludedEgress: [], maxAllocations: 2 });
  t.after(() => lease.close());
  assert.equal(await through(lease.proxyUrl, server.mediaUrl).then(r => r.body), 'media bytes');
});

test('an established lease stays verifiable after its bootstrap deadline', async t => {
  const { allocateLease } = await import('../proxy.mjs');
  const server = await upstream(t, { delayMs: 30 });
  const started = Date.now();
  const lease = await allocateLease(server.config, { excludedEgress: [], maxAllocations: 2,
    deadlineEpochMs: started + 120_000 });
  t.after(() => lease.close());
  t.mock.method(Date, 'now', () => started + 130_000);
  await lease.verify();
});

test('HTTPS CONNECT authentication failure also stops after one lease', async t => {
  const { allocateLease } = await import('../proxy.mjs');
  const server = await upstream(t, { connectStatus: 407 });
  server.config.egressUrl = 'https://example.invalid/egress';
  await assert.rejects(allocateLease(server.config, { excludedEgress: [], maxAllocations: 2 }),
    { category: 'PROXY_AUTH', httpStatus: 407 });
  assert.equal(server.usernames.size, 1);
});

test('proxy CONNECT 404 preserves its upstream status instead of becoming an origin failure', async t => {
  const { allocateLease } = await import('../proxy.mjs');
  const server = await upstream(t, { connectStatus: 404 });
  server.config.egressUrl = 'https://example.invalid/egress';
  await assert.rejects(allocateLease(server.config, { maxAllocations: 1 }),
    { category: 'PROXY_UNAVAILABLE', httpStatus: 404, responseFrom: 'proxy' });
});

test('a proxy Retry-After ends lease allocation and preserves its deadline', async t => {
  const { allocateLease } = await import('../proxy.mjs');
  const server = await upstream(t, { connectStatus: 429, connectRetryAfter: '600' });
  server.config.egressUrl = 'https://example.invalid/egress';
  const started = Date.now();
  await assert.rejects(allocateLease(server.config), error => {
    assert.equal(error.category, 'PROXY_UNAVAILABLE');
    assert.equal(error.httpStatus, 429);
    assert.ok(error.retryAfterEpochMs >= started + 600000);
    return true;
  });
  assert.equal(server.usernames.size, 1);
});

test('an explicit Retry-After preserves the directive on a proxy 503', async t => {
  const { allocateLease } = await import('../proxy.mjs');
  const server = await upstream(t, { connectStatus: 503, connectRetryAfter: '0' });
  server.config.egressUrl = 'https://example.invalid/egress';
  const began = Date.now();
  await assert.rejects(allocateLease(server.config), error => {
    assert.equal(error.category, 'PROXY_UNAVAILABLE');
    assert.equal(error.httpStatus, 503);
    assert.ok(error.retryAfterEpochMs >= began);
    return true;
  });
  assert.equal(server.usernames.size, 1);
});

test('a stalled CONNECT ends within the allocated probe deadline', async t => {
  const { allocateLease } = await import('../proxy.mjs');
  const server = await upstream(t, { stallConnect: true });
  server.config.egressUrl = 'https://example.invalid/egress';
  const started = performance.now();
  await assert.rejects(allocateLease(server.config, { maxAllocations: 1, deadlineEpochMs: Date.now() + 250 }),
    { category: 'PROXY_UNAVAILABLE', responseFrom: 'egress_probe' });
  assert.equal(server.tunnelHeaders.length, 1);
  assert.ok(performance.now() - started < 1500);
});

test('source relay blocks YouTube media tunnels before they reach the paid proxy', async t => {
  const { allocateLease } = await import('../proxy.mjs');
  const fixture = await upstream(t, { connectStatus: 502 });
  const lease = await allocateLease(fixture.config);
  t.after(() => lease.close());
  const relay = new URL(lease.proxyUrl);
  const status = await new Promise((resolve, reject) => {
    const socket = connect(Number(relay.port), relay.hostname);
    let response = '';
    socket.setTimeout(3000, () => socket.destroy(new Error('tunnel timeout')));
    socket.on('error', reject);
    socket.on('connect', () => socket.write('CONNECT rr1.googlevideo.com:443 HTTP/1.1\r\nHost: rr1.googlevideo.com:443\r\n\r\n'));
    socket.on('data', data => {
      response += data;
      if (response.includes('\r\n')) { socket.destroy(); resolve(Number(response.split(' ')[1])); }
    });
  });
  assert.equal(status, 403);
  assert.equal(fixture.tunnelHeaders.length, 0);
});
