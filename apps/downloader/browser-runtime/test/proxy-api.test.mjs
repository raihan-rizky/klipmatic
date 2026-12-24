import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startSession } from '../browser.mjs';
import { allocateLease } from '../proxy.mjs';
import { through } from './fixtures.mjs';

const key = 'test-only-fingerprint-key-32-bytes';
const firstIp = '203.0.113.12';
const rotatedIp = '203.0.113.34';
const fallbackIp = '203.0.113.56';
const fingerprint = ip => createHmac('sha256', key).update(ip).digest('hex');

async function listen(t, handler) {
  const server = createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  return server.address().port;
}

async function proxyApis(t, { rotationStatus = 200, rotates = true } = {}) {
  const calls = [];
  const authorizations = [];
  let primaryIp = firstIp;
  const primaryPort = await listen(t, (req, res) => {
    authorizations.push(req.headers['proxy-authorization']);
    res.end(JSON.stringify({ ip: primaryIp }));
  });
  const fallbackPort = await listen(t, (req, res) => {
    authorizations.push(req.headers['proxy-authorization']);
    res.end(JSON.stringify({ ip: fallbackIp }));
  });
  const generated = port => JSON.stringify({
    code: 200, success: 'true', msg: '', error: '', data: [{ ip: '127.0.0.1', port }],
  });
  const primaryApi = await listen(t, (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    calls.push([url.pathname, Object.fromEntries(url.searchParams)]);
    if (url.pathname === '/change') {
      if (rotationStatus === 200 && rotates) primaryIp = rotatedIp;
      res.writeHead(rotationStatus).end('rotation response');
    } else {
      res.end(generated(primaryPort));
    }
  });
  const fallbackApi = await listen(t, (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    calls.push(['loki' + url.pathname, Object.fromEntries(url.searchParams)]);
    res.end(generated(fallbackPort));
  });
  return {
    calls, authorizations, primaryPort,
    config: {
      proxyApi: {
        primaryUrl: `http://127.0.0.1:${primaryApi}/gen?zone=custom&ptype=1&region=ID&count=1&proto=http&stype=json&sessType=sticky&sessTime=180&sessAuto=1`,
        fallbackUrl: `http://127.0.0.1:${fallbackApi}/gen?zone=custom&ptype=1&count=1&proto=http&stype=json&sessType=sticky&sessTime=180&sessAuto=1`,
        change: { key: 'test-rotation-key', ts: '1790000000000' },
      },
      ttlSeconds: 1800, fingerprintKey: key, egressUrl: 'http://127.0.0.1:9/egress',
    },
  };
}

test('allowlisted allocation opens a relay without sending proxy credentials', async t => {
  const { config, calls, authorizations } = await proxyApis(t);
  const lease = await allocateLease(config);
  t.after(() => lease.close());
  assert.equal(lease.fingerprint, fingerprint(firstIp));
  await lease.verify();
  assert.deepEqual(calls.map(([path]) => path), ['/gen']);
  assert.deepEqual(authorizations, [undefined, undefined]);
});

test('an excluded 711Proxy exit is rotated on the same allocated host and port', async t => {
  const { config, calls, primaryPort } = await proxyApis(t);
  const lease = await allocateLease(config, { excludedEgress: [fingerprint(firstIp)] });
  t.after(() => lease.close());
  assert.equal(lease.fingerprint, fingerprint(rotatedIp));
  assert.deepEqual(calls.map(([path]) => path), ['/gen', '/change']);
  assert.deepEqual(calls[1][1], {
    key: 'test-rotation-key', ts: '1790000000000', ptype: '1', zone: 'custom', region: 'ID',
    port: String(primaryPort),
  });
});

for (const [description, response] of [
  ['returns HTTP 403', { rotationStatus: 403 }],
  ['leaves the excluded exit unchanged', { rotates: false }],
]) {
  test(`LokiProxy gets the retry when 711Proxy rotation ${description}`, async t => {
    const { config, calls } = await proxyApis(t, response);
    const lease = await allocateLease(config, { excludedEgress: [fingerprint(firstIp)] });
    t.after(() => lease.close());
    assert.equal(lease.fingerprint, fingerprint(fallbackIp));
    assert.deepEqual(calls.map(([path]) => path), ['/gen', '/change', 'loki/gen']);
    assert.equal(calls[2][1].key, undefined);
    assert.equal(calls[2][1].ts, undefined);
  });
}

test('browser bootstrap retries with the same 711Proxy slot after closing the prior browser', async t => {
  const { config, calls } = await proxyApis(t);
  const root = await mkdtemp(join(tmpdir(), 'klipmatic-proxy-api-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = {
    jobId: 'test-job', workerId: 'test-worker', attempt: 1, excludedEgress: [],
    url: 'http://127.0.0.1:9/source', profileDir: join(root, 'chrome'), deadlineEpochMs: Date.now() + 10_000,
  };
  let started = 0;
  let closed = 0;
  const session = await startSession(input, {
    config,
    mcpFactory: async ({ proxyUrl }) => {
      assert.equal(started, closed);
      const browser = ++started;
      let page;
      const reply = text => ({ content: [{ type: 'text', text }] });
      return {
        async tool(name, args) {
          if (name === 'list_pages') return reply('1: about:blank');
          if (name === 'navigate_page') { page = args.url; return reply('navigated'); }
          if (name === 'list_network_requests') return reply('');
          assert.equal(name, 'evaluate_script');
          let value = { url: input.url, userAgent: 'test-browser', cookie: '' };
          if (page === config.egressUrl) {
            const { body } = await through(proxyUrl, page);
            value = browser === 1 ? '198.51.100.10' : JSON.parse(body).ip;
          }
          return reply('```json\n' + JSON.stringify(value) + '\n```');
        },
        async close() { closed++; },
      };
    },
  });
  t.after(() => session.close());
  assert.equal(session.ready.egressFingerprint, fingerprint(rotatedIp));
  assert.equal(closed, 2);
  assert.deepEqual(calls.map(([path]) => path), ['/gen', '/change']);
});
