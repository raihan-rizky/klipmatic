import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, stat, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { through, throughTunnel, upstream } from './fixtures.mjs';

async function setup(t, upstreamOptions) {
  const root = await mkdtemp(join(tmpdir(), 'klipmatic-browser-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const server = await upstream(t, upstreamOptions);
  return { ...server, root, request: (attempt, excludedEgress = []) => ({
    jobId: 'test-job', workerId: 'test-worker', attempt, url: server.mediaUrl,
    excludedEgress, profileDir: join(root, `attempt-${attempt}`), deadlineEpochMs: Date.now() + 10_000,
  }) };
}

// The transport is real; only the external MCP/browser process is replaced.
function browserFactory(state) {
  return async options => {
    state.starts.push(options);
    const request = url => through(options.proxyUrl, state.route ? state.route(url) : url);
    const media = { paused: false, autoplay: true, pause() { this.paused = true; } };
    const document = { body: { innerText: '' }, cookie: `visible=attempt${state.starts.length}`,
      querySelectorAll: () => [media] };
    const location = { href: 'about:blank' };
    const context = { document, location, URL, navigator: { userAgent: 'test-browser-ua' },
      performance: { getEntriesByType: () => [{ responseStatus: state.watchStatus ?? 200 }] },
      fetch: async (url, init = {}) => {
        if (url === state.watchUrl) {
          state.watchHeadCount = (state.watchHeadCount ?? 0) + 1;
          return { status: state.watchHeadStatus ?? 200, headers: new Headers({ 'Retry-After': '600' }) };
        }
        if (state.stallHead && init.method === 'HEAD') {
          return new Promise((_, reject) => init.signal?.addEventListener('abort',
            () => reject(new Error('fixture HEAD timeout')), { once: true }));
        }
        return request(url);
      }, AbortSignal, MutationObserver: class { observe() {} },
      window: { ytInitialPlayerResponse: state.watchPlayer }, setInterval: () => 1 };
    state.media.push(media);
    return {
      async tool(name, args) {
        if (name === 'list_pages') return { content: [{ type: 'text', text: '1: about:blank [selected]' }] };
        if (name === 'navigate_page') {
          state.onNavigate?.();
          if (state.navigationDelay) await new Promise(resolve => setTimeout(resolve, state.navigationDelay));
          location.href = args.url;
          if (args.url === state.watchUrl) return { content: [{ type: 'text', text: 'navigated' }] };
          if (args.url === state.tunnelTarget) {
            await throughTunnel(options.proxyUrl, args.url).catch(error => {
              if (!state.navigationErrorAsText) throw error;
              location.href = 'chrome-error://chromewebdata/';
            });
            if (location.href.startsWith('chrome-error:')) {
              return { content: [{ type: 'text', text: 'Unable to navigate' }] };
            }
          }
          const { body } = await request(args.url);
          document.body.innerText = args.url === state.egressUrl && state.starts.length <= state.badEgressBrowsers
            ? JSON.stringify({ ip: '198.51.100.9' }) : body;
          return { content: [{ type: 'text', text: 'navigated' }] };
        }
        if (name === 'evaluate_script') {
          const result = await runInNewContext(`(${args.function})()`, context);
          return { content: [{ type: 'text', text: '```json\n' + JSON.stringify(result) + '\n```' }] };
        }
        if (name === 'list_network_requests') {
          if (args.resourceTypes.includes('document') && location.href === state.watchUrl) {
            return { content: [{ type: 'text',
              text: `reqid=42 GET ${location.href} [failed - ${state.watchStatus}]` }] };
          }
          const entries = Array.from({ length: state.priorRequests ?? 0 }, (_, i) =>
            `reqid=${i + 2} GET ${location.href}/asset/${i} [success - 200]`);
          entries.push(`reqid=1 HEAD ${location.href} [success - 200]`);
          const start = (args.pageIdx ?? 0) * (args.pageSize ?? entries.length);
          return { content: [{ type: 'text', text: entries.slice(start, start + (args.pageSize ?? entries.length)).join('\n') }] };
        }
        if (name === 'get_network_request' && args.reqid === 42) {
          return { content: [{ type: 'text', text: '## Response Headers\n- retry-after: 600' }] };
        }
        if (name === 'get_network_request') return { content: [{ type: 'text', text:
          `## Request Headers\n- cookie: visible=attempt${state.starts.length}; httponly=secret${state.starts.length}\n## Response Headers\n- content-type: text/html` }] };
        throw new Error(`unexpected MCP tool: ${name}`);
      },
      async close() {
        if (state.closeDelay) await new Promise(resolve => setTimeout(resolve, state.closeDelay));
        if (state.closeError) throw state.closeError;
        state.closed++;
      },
    };
  };
}

const watchUrl = 'https://www.youtube.com/watch?v=srREmJr8BwI';
const watchPlayer = {
  videoDetails: { videoId: 'srREmJr8BwI', lengthSeconds: '87', isPrivate: false,
    title: 'Permissioned fixture', author: 'Creator' },
  microformat: { playerMicroformatRenderer: { isUnlisted: true } },
  playabilityStatus: { status: 'OK' },
  streamingData: { signedUrl: 'https://example.invalid/private-stream' },
};

const mock711Proxy = {
  provider: '711proxy', endpoint: 'https://allocator.invalid/lease', token: 'fixture-token',
  proxyOrigin: 'https://standby.invalid:8443', ttlSeconds: 600,
};

function issuerResponse(receive, statusCode, headers, body = '') {
  const request = new EventEmitter();
  request.destroy = () => {};
  request.end = () => queueMicrotask(() => {
    const response = Readable.from([Buffer.from(body)]);
    receive(Object.assign(response, { statusCode, headers }));
  });
  return request;
}

test('711Proxy primary allocates directly without CLIProxy credentials or retries on refusal', async t => {
  const { startSession } = await import('../browser.mjs');
  const { validateConfig } = await import('../proxy.mjs');
  const fixture = await setup(t);
  const config = {
    provider: '711proxy', gatewayIps: ['8.8.4.4'], ttlSeconds: 1800,
    fingerprintKey: fixture.config.fingerprintKey, egressUrl: 'https://neutral.invalid/ip',
  };
  validateConfig(config);
  for (const invalid of [{ gatewayIps: [] }, { provider: 'unknown' }, { fallback711Proxy: {} },
    { egressUrl: 'http://127.0.0.1' }, { password: 'unused' }]) {
    assert.throws(() => validateConfig({ ...config, ...invalid }), { category: 'PROXY_CONFIG' });
  }
  const requests = [];
  await assert.rejects(startSession({ ...fixture.request(1), url: watchUrl }, {
    config,
    allocatorRequest(endpoint, options, receive) {
      requests.push(endpoint.hostname);
      return issuerResponse(receive, 403, {});
    },
  }), { category: 'PROXY_AUTH', httpStatus: 403 });
  assert.deepEqual(requests, ['as.rotgbapi.trustsource.live']);
  assert.equal(fixture.tunnelHeaders.length, 0);
});

test('711Proxy primary sends only the verified sticky route to the browser lease', async t => {
  const { startSession } = await import('../browser.mjs');
  const { allocateLease } = await import('../proxy.mjs');
  const fixture = await setup(t);
  const config = {
    provider: '711proxy', gatewayIps: ['8.8.4.4'], ttlSeconds: 1800,
    fingerprintKey: fixture.config.fingerprintKey, egressUrl: 'https://neutral.invalid/ip',
  };
  const state = { starts: [], media: [], closed: 0, watchUrl, watchPlayer,
    route: url => url === config.egressUrl ? fixture.config.egressUrl : url };
  const events = [];
  const session = await startSession({ ...fixture.request(1), url: watchUrl }, {
    config, mcpFactory: browserFactory(state),
    onEvent: name => events.push(name),
    allocatorRequest(_endpoint, _options, receive) {
      return issuerResponse(receive, 200, { 'content-type': 'text/plain' }, '8.8.4.4:45678');
    },
    async leaseFactory(settings, options) {
      assert.equal(settings.provider, '711proxy');
      assert.equal(options.allocatedRoute.proxy.href, 'http://8.8.4.4:45678/');
      assert.equal(options.maxAllocations, 1);
      assert.ok(options.deferSource && options.httpsSourceOnly);
      // Substitute the loopback proxy only after checking the selected route.
      return allocateLease(fixture.config, { ...options, allocatedRoute: undefined });
    },
  });
  t.after(() => session.close());
  assert.deepEqual(events, ['lease_verified']);
  assert.equal(state.starts.length, 1);
});

test('a private whitelist configuration enables one fallback on a primary transport error', async t => {
  const { startSession } = await import('../browser.mjs');
  const fixture = await setup(t, { connectStatus: 503 });
  const path = join(fixture.root, 'session.json');
  await writeFile(path, JSON.stringify({
    ...fixture.config, egressUrl: 'https://neutral.invalid/ip',
    fallback711Proxy: { enabled: true, provider: '711proxy', gatewayIps: ['8.8.4.4'], ttlSeconds: 1800 },
  }), { mode: 0o600 });
  const previous = process.env.CLIPROXY_SESSION_CONFIG_FILE;
  process.env.CLIPROXY_SESSION_CONFIG_FILE = path;
  t.after(() => {
    if (previous === undefined) delete process.env.CLIPROXY_SESSION_CONFIG_FILE;
    else process.env.CLIPROXY_SESSION_CONFIG_FILE = previous;
  });
  const methods = [];
  await assert.rejects(startSession({ ...fixture.request(1), url: watchUrl }, {
    allocatorRequest(_endpoint, options, receive) {
      methods.push(options.method);
      return issuerResponse(receive, 429, { 'retry-after': '60' });
    },
  }), { category: 'PROXY_UNAVAILABLE', httpStatus: 429, responseFrom: 'proxy' });
  assert.deepEqual(methods, ['GET']);
  assert.equal(fixture.tunnelHeaders.length, 1);
});

test('isolated failover refuses the old list of fallback providers', async t => {
  const { startSession } = await import('../browser.mjs');
  const fixture = await setup(t);
  const state = { starts: [], media: [], closed: 0, watchUrl, watchPlayer };
  const starting = startSession({ ...fixture.request(1), url: watchUrl }, {
    config: { ...fixture.config, fallbackAllocators: [mock711Proxy, { ...mock711Proxy, provider: 'other' }] },
    enableAllocatorFailover: true,
    allocatorRequest: () => assert.fail('A provider list cannot be used'),
    mcpFactory: browserFactory(state),
  });
  await assert.rejects(starting.then(async session => { await session.close(); }), { category: 'PROXY_CONFIG' });
  assert.equal(fixture.usernames.size, 0);
});

test('an explicit 711Proxy test opt-in requires an injected transport', async t => {
  const { startSession } = await import('../browser.mjs');
  const fixture = await setup(t);
  const state = { starts: [], media: [], closed: 0, watchUrl, watchPlayer };
  const starting = startSession({ ...fixture.request(1), url: watchUrl }, {
    config: { ...fixture.config, fallback711Proxy: mock711Proxy },
    enableAllocatorFailover: true, mcpFactory: browserFactory(state),
  });
  await assert.rejects(starting.then(async session => { await session.close(); }), { category: 'PROXY_CONFIG' });
  assert.equal(fixture.usernames.size, 0);
});

test('Watch page metadata carries the current playable video without stream data', async t => {
  const { startSession } = await import('../browser.mjs');
  const fixture = await setup(t);
  const state = { starts: [], media: [], closed: 0, watchUrl, watchPlayer };
  const session = await startSession({ ...fixture.request(1), url: watchUrl },
    { config: fixture.config, mcpFactory: browserFactory(state) });
  t.after(() => session.close());
  assert.deepEqual(session.ready.pageMetadata, {
    videoId: 'srREmJr8BwI', durationSec: 87, title: 'Permissioned fixture', channel: 'Creator',
    availability: 'unlisted', thumbnailUrl: null,
  });
  assert.equal(state.watchHeadCount, 1);
});

test('Watch page metadata from a different video is discarded', async t => {
  const { startSession } = await import('../browser.mjs');
  const fixture = await setup(t);
  const state = { starts: [], media: [], closed: 0, watchUrl,
    watchPlayer: { ...watchPlayer, videoDetails: { ...watchPlayer.videoDetails, videoId: 'dQw4w9WgXcQ' } } };
  const session = await startSession({ ...fixture.request(1), url: watchUrl },
    { config: fixture.config, mcpFactory: browserFactory(state) });
  t.after(() => session.close());
  assert.equal(session.ready.pageMetadata, undefined);
});

test('Watch page login refusal ends the session before another source request', async t => {
  const { startSession } = await import('../browser.mjs');
  const fixture = await setup(t);
  const state = { starts: [], media: [], closed: 0, watchUrl,
    watchPlayer: { playabilityStatus: { status: 'LOGIN_REQUIRED', reason: 'private-provider-text' } } };
  await assert.rejects(async () => {
    const session = await startSession({ ...fixture.request(1), url: watchUrl },
      { config: fixture.config, mcpFactory: browserFactory(state) });
    await session.close();
  },
  { category: 'SOURCE_RESTRICTED', responseFrom: 'source', phase: 'source_context', playbackReason: 'LOGIN_REQUIRED' });
  assert.equal(state.watchHeadCount ?? 0, 0);
  assert.equal(state.closed, 1);
});

for (const [playabilityStatus, expected] of [
  [{ status: 'LOGIN_REQUIRED', reason: 'Sign in to confirm you’re not a bot' }, 'BOT_CHECK'],
  [{ status: 'LOGIN_REQUIRED', reason: 'Sign in to confirm your age' }, 'AGE_CHECK_REQUIRED'],
  [{ status: 'LOGIN_REQUIRED', messages: ['This video is private'] }, 'PRIVATE'],
  [{ status: 'UNPLAYABLE', errorScreen: { playerCaptchaViewModel: {} } }, 'CAPTCHA'],
  [{ status: 'UNPLAYABLE', errorScreen: { playerErrorMessageRenderer: {
    subreason: { runs: [{ text: 'The uploader has not made this video available in your country' }] },
  } } }, 'GEO_RESTRICTED'],
  [{ status: 'ERROR', reason: 'Video unavailable' }, 'VIDEO_UNAVAILABLE'],
  [{ status: 'ERROR', reason: 'sensitive-provider-text' }, 'ERROR'],
]) {
  test(`Watch refusal reports only ${expected} and stops before HEAD`, async t => {
    const { startSession } = await import('../browser.mjs');
    const { sessionDiagnostic } = await import('../proxy.mjs');
    const fixture = await setup(t);
    const state = { starts: [], media: [], closed: 0, watchUrl, watchPlayer: { playabilityStatus } };
    await assert.rejects(startSession({ ...fixture.request(1), url: watchUrl },
      { config: fixture.config, mcpFactory: browserFactory(state) }), error => {
      const frame = sessionDiagnostic(error);
      assert.equal(frame.category, 'SOURCE_RESTRICTED');
      assert.equal(frame.playbackReason, expected);
      assert.doesNotMatch(JSON.stringify(frame), /sensitive-provider-text|Sign in|uploader/);
      return true;
    });
    assert.equal(state.watchHeadCount ?? 0, 0);
    assert.equal(state.starts.length, 1);
    assert.equal(state.closed, 1);
  });
}

for (const [response, watchHeadCount] of [[{ watchStatus: 429 }, 0], [{ watchHeadStatus: 429 }, 1]]) {
  test(`Watch ${watchHeadCount ? 'HEAD' : 'document'} rate limit keeps Retry-After`, async t => {
    const { startSession } = await import('../browser.mjs');
    const fixture = await setup(t);
    const state = { starts: [], media: [], closed: 0, watchUrl, watchPlayer, ...response };
    const began = Date.now();
    await assert.rejects(async () => {
      const session = await startSession({ ...fixture.request(1), url: watchUrl },
        { config: fixture.config, mcpFactory: browserFactory(state) });
      await session.close();
    }, error => {
      assert.deepEqual([error.category, error.httpStatus, error.responseFrom], ['SOURCE_HTTP', 429, 'source']);
      assert.ok(error.retryAfterEpochMs >= began + 600_000);
      return true;
    });
    assert.equal(state.watchHeadCount ?? 0, watchHeadCount);
    assert.equal(state.starts.length, 1);
  });
}

for (const [response, status, category, watchHeadCount] of [
  [{ watchStatus: 403 }, 403, 'SOURCE_RESTRICTED', 0],
  [{ watchHeadStatus: 403 }, 403, 'SOURCE_RESTRICTED', 1],
  [{ watchHeadStatus: 503 }, 503, 'SOURCE_HTTP', 1],
]) {
  test(`Watch ${watchHeadCount ? 'HEAD' : 'document'} HTTP ${status} preserves the source refusal and cooldown`, async t => {
    const { startSession } = await import('../browser.mjs');
    const fixture = await setup(t);
    const state = { starts: [], media: [], closed: 0, watchUrl, watchPlayer, ...response };
    const began = Date.now();
    await assert.rejects(async () => {
      const session = await startSession({ ...fixture.request(1), url: watchUrl },
        { config: fixture.config, mcpFactory: browserFactory(state) });
      await session.close();
    }, error => {
      assert.deepEqual([error.category, error.httpStatus, error.responseFrom], [category, status, 'source']);
      assert.ok(error.retryAfterEpochMs >= began + 600_000);
      return true;
    });
    assert.equal(state.watchHeadCount ?? 0, watchHeadCount);
    assert.equal(state.starts.length, 1);
  });
}

test('fresh lease and profile per attempt, with no cookies carried across sessions', async t => {
  const { startSession } = await import('../browser.mjs');
  const fixture = await setup(t);
  const state = { starts: [], media: [], closed: 0 };
  const options = { config: fixture.config, mcpFactory: browserFactory(state) };
  const first = await startSession(fixture.request(1), options);
  const firstCookie = await readFile(first.ready.cookieFile, 'utf8');
  const prior = first.ready.egressFingerprint;
  await first.close();
  const second = await startSession(fixture.request(2, [prior]), options);
  t.after(() => second.close());
  assert.notEqual(second.ready.egressFingerprint, prior);
  assert.notEqual(state.starts[0].profileDir, state.starts[1].profileDir);
  assert.match(firstCookie, /httponly\tsecret1/);
  const secondCookie = await readFile(second.ready.cookieFile, 'utf8');
  assert.match(secondCookie, /httponly\tsecret2/);
  assert.doesNotMatch(secondCookie, /secret1/);
});

test('a TikTok share opens the resolved page and hands its URL and host-scoped cookies to the worker', async t => {
  const { startSession } = await import('../browser.mjs');
  const fixture = await setup(t);
  const short = 'https://vt.tiktok.com/ZSabcdef/';
  const video = 'https://www.tiktok.com/@creator/video/7123456789012345678';
  const visited = [];
  const state = {
    starts: [], media: [], closed: 0,
    route(url) {
      if (url === fixture.config.egressUrl) return url;
      visited.push(url);
      return fixture.mediaUrl;
    },
  };
  const session = await startSession({ ...fixture.request(1), url: short }, {
    config: fixture.config, mcpFactory: browserFactory(state),
    shareRequest: async url => {
      assert.equal(url.href, short);
      return Response.redirect(video + '?tracking=discard');
    },
  });
  t.after(() => session.close());
  assert.deepEqual(visited, [video, video]);
  assert.equal(session.ready.resolvedUrl, video);
  assert.match(await readFile(session.ready.cookieFile, 'utf8'), /^www\.tiktok\.com\tFALSE\t\/\tTRUE\t/m);
});

test('handoff releases Chrome and retains the verified relay and cookies until final close', async t => {
  const { startSession } = await import('../browser.mjs');
  const fixture = await setup(t);
  const state = { starts: [], media: [], closed: 0, closeDelay: 80 };
  const input = fixture.request(1);
  const session = await startSession(input, { config: fixture.config, mcpFactory: browserFactory(state) });
  t.after(() => session.close());
  assert.equal(state.media[0].paused, true);
  assert.equal(state.media[0].autoplay, false);
  assert.equal(state.closed, 1);
  assert.match(await readFile(session.ready.cookieFile, 'utf8'), /httponly\tsecret1/);
  assert.deepEqual(await through(session.ready.proxyUrl, fixture.mediaUrl), { status: 200, body: 'media bytes' });
  await session.close();
  await session.close();
  assert.equal(state.closed, 1);
  await assert.rejects(stat(input.profileDir), { code: 'ENOENT' });
  await assert.rejects(through(session.ready.proxyUrl, fixture.mediaUrl), { code: 'ECONNREFUSED' });
});

test('an ambiguous egress mismatch cleans up without opening a second lease', async t => {
  const { startSession } = await import('../browser.mjs');
  const fixture = await setup(t);
  const input = fixture.request(1);
  const state = { starts: [], media: [], closed: 0, egressUrl: fixture.config.egressUrl, badEgressBrowsers: 1 };
  const recreate = browserFactory(state);
  const events = [];
  const marker = join(input.profileDir, 'browser-owned');
  await assert.rejects(startSession(input, {
    config: fixture.config,
    onEvent: (event, data) => events.push({ event, data }),
    mcpFactory: async options => {
      await writeFile(marker, 'first');
      return recreate(options);
    },
  }), { category: 'PROXY_UNAVAILABLE', phase: 'browser_egress' });
  assert.equal(fixture.usernames.size, 1);
  assert.equal(state.closed, 1);
  assert.deepEqual(events.map(({ event }) => event), ['lease_verified']);
  await assert.rejects(stat(marker), { code: 'ENOENT' });
  await assert.rejects(through(state.starts[0].proxyUrl, fixture.mediaUrl), { code: 'ECONNREFUSED' });
});

test('confirmed pre-origin CONNECT outages can consume only the two existing primary lease slots', async t => {
  const { startSession } = await import('../browser.mjs');
  const fixture = await setup(t, { connectStatus: 503 });
  const input = { ...fixture.request(1), url: 'https://source.invalid/watch' };
  const events = [];
  await assert.rejects(startSession(input, {
    config: { ...fixture.config, egressUrl: 'https://neutral.invalid/ip' },
    mcpFactory: () => assert.fail('Neither proxy established a route'),
    onEvent: (event, data) => events.push({ event, data }),
  }), { category: 'PROXY_UNAVAILABLE', phase: 'allocate_proxy', httpStatus: 503 });
  assert.equal(fixture.usernames.size, 2);
  assert.equal(fixture.tunnelHeaders.length, 2);
  assert.deepEqual(events.map(({ event }) => event), ['bootstrap_retry']);
  assert.equal(events[0].data.phase, 'allocate_proxy');
  assert.equal(events[0].data.httpStatus, 503);
  await assert.rejects(stat(input.profileDir), { code: 'ENOENT' });
});

test('a source CONNECT cooldown after successful Chrome egress prevents another bootstrap', async t => {
  const { startSession } = await import('../browser.mjs');
  const fixture = await setup(t, { connectStatus: 429, connectRetryAfter: '600' });
  const input = { ...fixture.request(1), url: 'https://source.invalid/watch' };
  const state = { starts: [], media: [], closed: 0, tunnelTarget: input.url, navigationErrorAsText: true };
  const began = Date.now();
  await assert.rejects(startSession(input, { config: fixture.config, mcpFactory: browserFactory(state) }), error => {
    assert.equal(error.category, 'PROXY_UNAVAILABLE');
    assert.equal(error.phase, 'source_context');
    assert.equal(error.responseFrom, 'proxy');
    assert.equal(error.httpStatus, 429);
    assert.ok(error.retryAfterEpochMs >= began + 600000);
    return true;
  });
  assert.equal(state.closed, 1);
  assert.equal(fixture.usernames.size, 1);
  await assert.rejects(stat(input.profileDir), { code: 'ENOENT' });
});

test('a source CONNECT failure after navigation starts cannot replace the route', async t => {
  const { startSession } = await import('../browser.mjs');
  const fixture = await setup(t, { connectStatus: 503 });
  const input = { ...fixture.request(1), url: 'https://source.invalid/watch' };
  const state = { starts: [], media: [], closed: 0, tunnelTarget: input.url, navigationErrorAsText: true };
  await assert.rejects(startSession(input, { config: fixture.config, mcpFactory: browserFactory(state) }),
    { category: 'PROXY_UNAVAILABLE', phase: 'source_context', httpStatus: 503 });
  assert.equal(fixture.tunnelHeaders.length, 1);
  assert.equal(state.starts.length, 1);
  await assert.rejects(stat(input.profileDir), { code: 'ENOENT' });
});

test('configured allocator receives only the pre-origin failure before any browser source access', async t => {
  const { startSession } = await import('../browser.mjs');
  const fixture = await setup(t, { connectStatus: 503 });
  const input = { ...fixture.request(1), url: 'https://source.invalid/watch' };
  const config = { ...fixture.config, egressUrl: 'https://neutral.invalid/ip', fallback711Proxy: mock711Proxy };
  let contacted = 0;
  const events = [];
  await assert.rejects(startSession(input, {
    config, enableAllocatorFailover: true,
    onEvent: event => events.push(event),
    allocatorRequest() {
      contacted++;
      assert.equal(fixture.tunnelHeaders.length, 1);
      const error = new Error('fixture-only transport failure');
      error.code = 'ECONNREFUSED';
      throw error;
    },
    mcpFactory() { assert.fail('No route reached browser startup'); },
  }), { category: 'PROXY_UNAVAILABLE' });
  assert.equal(contacted, 1);
  assert.deepEqual(events, ['bootstrap_retry']);
  await assert.rejects(stat(input.profileDir), { code: 'ENOENT' });
});

for (const enableAllocatorFailover of [undefined, true]) {
  test(`healthy primary makes no allocator request with opt-in ${Boolean(enableAllocatorFailover)}`, async t => {
    const { startSession } = await import('../browser.mjs');
    const fixture = await setup(t);
    const state = { starts: [], media: [], closed: 0, watchUrl, watchPlayer };
    const session = await startSession({ ...fixture.request(1), url: watchUrl }, {
      config: { ...fixture.config, fallback711Proxy: mock711Proxy }, enableAllocatorFailover,
      allocatorRequest: () => assert.fail('Unexpected allocator request'),
      mcpFactory: browserFactory(state),
    });
    t.after(() => session.close());
    assert.equal(state.starts.length, 1);
    assert.equal(fixture.usernames.size, 1);
  });
}

test('a confirmed pre-origin transport failure can select the single 711Proxy fixture route', async t => {
  const { startSession } = await import('../browser.mjs');
  const { allocateLease, ProxyTransportFailure } = await import('../proxy.mjs');
  const fixture = await setup(t);
  const attempted = [];
  const leases = [];
  const events = [];
  const state = { starts: [], media: [], closed: 0, watchUrl, watchPlayer };
  const input = { ...fixture.request(1), url: watchUrl };
  const session = await startSession(input, {
    config: { ...fixture.config, fallback711Proxy: mock711Proxy }, enableAllocatorFailover: true,
    onEvent: (name, data) => events.push({ name, data }),
    async leaseFactory(config, options) {
      if (!options.allocatedRoute) throw new ProxyTransportFailure(594);
      leases.push(options.allocatedRoute.proxy.origin);
      // Only the approved local fixture receives any traffic during this test.
      return allocateLease(config, { ...options, allocatedRoute: undefined });
    },
    allocatorRequest(endpoint, _opts, receive) {
      attempted.push(endpoint.hostname);
      return issuerResponse(receive, 200, { 'content-type': 'text/plain' },
        'https://sticky:fixture-only@standby.invalid:8443');
    },
    async mcpFactory(options) {
      assert.equal((await through(options.proxyUrl, fixture.mediaUrl)).status, 403);
      assert.equal(fixture.originHeaders.length, 0);
      return browserFactory(state)(options);
    },
  });
  t.after(() => session.close());
  assert.deepEqual(attempted, ['allocator.invalid']);
  assert.deepEqual(leases, ['https://standby.invalid:8443']);
  assert.equal(state.starts.length, 1);
  assert.equal(fixture.usernames.size, 1);
  assert.deepEqual(events.map(event => event.name), ['bootstrap_retry', 'lease_verified']);
  assert.doesNotMatch(JSON.stringify(events), /fixture-token|allocator\.invalid|standby\.invalid|fixture-only/);
  assert.equal(session.ready.proxyUrl, state.starts[0].proxyUrl);
  assert.equal((await through(session.ready.proxyUrl, fixture.mediaUrl)).status, 403);
  assert.equal(fixture.originHeaders.length, 0);
});

test('a 711Proxy allocator cooldown ends the single fallback attempt', async t => {
  const { startSession } = await import('../browser.mjs');
  const fixture = await setup(t, { connectStatus: 503 });
  const received = [];
  const began = Date.now();
  await assert.rejects(startSession({ ...fixture.request(1), url: 'https://source.invalid/watch' }, {
    config: { ...fixture.config, egressUrl: 'https://neutral.invalid/ip', fallback711Proxy: mock711Proxy },
    enableAllocatorFailover: true,
    allocatorRequest(endpoint, _opts, receive) {
      received.push(endpoint.hostname);
      return issuerResponse(receive, 429, { 'retry-after': '600' });
    },
  }), error => {
    assert.equal(error.httpStatus, 429);
    assert.ok(error.retryAfterEpochMs >= began + 600_000);
    return true;
  });
  assert.deepEqual(received, ['allocator.invalid']);
});

test('an unexplained proxy CONNECT 404 cannot allocate another provider', async t => {
  const { startSession } = await import('../browser.mjs');
  const fixture = await setup(t, { connectStatus: 404 });
  await assert.rejects(startSession({ ...fixture.request(1), url: watchUrl }, {
    config: { ...fixture.config, egressUrl: 'https://neutral.invalid/ip', fallback711Proxy: mock711Proxy },
    enableAllocatorFailover: true,
    allocatorRequest: () => assert.fail('A proxy CONNECT 404 has ambiguous provenance'),
  }), { httpStatus: 404, responseFrom: 'proxy', phase: 'allocate_proxy' });
  assert.equal(fixture.tunnelHeaders.length, 1);
});

test('a source login challenge cannot trigger allocator failover', async t => {
  const { startSession } = await import('../browser.mjs');
  const fixture = await setup(t);
  const state = { starts: [], media: [], closed: 0, watchUrl,
    watchPlayer: { playabilityStatus: { status: 'LOGIN_REQUIRED' } } };
  await assert.rejects(startSession({ ...fixture.request(1), url: watchUrl }, {
    config: { ...fixture.config, fallback711Proxy: mock711Proxy }, enableAllocatorFailover: true,
    allocatorRequest: () => assert.fail('A login challenge cannot allocate another provider'),
    mcpFactory: browserFactory(state),
  }), { category: 'SOURCE_RESTRICTED', responseFrom: 'source' });
  assert.equal(state.starts.length, 1);
  assert.equal(state.watchHeadCount ?? 0, 0);
});

for (const status of [401, 403, 404, 429]) {
  test(`source HTTP ${status} keeps the selected route with configured failover enabled`, async t => {
    const { startSession } = await import('../browser.mjs');
    const fixture = await setup(t);
    const state = { starts: [], media: [], closed: 0, watchUrl, watchPlayer, watchStatus: status };
    const began = Date.now();
    await assert.rejects(startSession({ ...fixture.request(1), url: watchUrl }, {
      config: { ...fixture.config, fallback711Proxy: mock711Proxy }, enableAllocatorFailover: true,
      allocatorRequest: () => assert.fail('A source reply cannot allocate another route'),
      mcpFactory: browserFactory(state),
    }), error => {
      assert.equal(error.httpStatus, status);
      assert.equal(error.responseFrom, 'source');
      assert.ok(error.retryAfterEpochMs >= began + 600_000);
      return true;
    });
    assert.equal(state.starts.length, 1);
    assert.equal(fixture.usernames.size, 1);
  });
}

test('an ambiguous egress identity mismatch fails closed without trying a configured provider', async t => {
  const { startSession } = await import('../browser.mjs');
  const fixture = await setup(t);
  const state = { starts: [], media: [], closed: 0, egressUrl: fixture.config.egressUrl, badEgressBrowsers: 1 };
  await assert.rejects(startSession({ ...fixture.request(1), url: watchUrl }, {
    config: { ...fixture.config, fallback711Proxy: mock711Proxy }, enableAllocatorFailover: true,
    allocatorRequest: () => assert.fail('An ambiguous egress mismatch cannot allocate another provider'),
    mcpFactory: browserFactory(state),
  }), { category: 'PROXY_UNAVAILABLE', phase: 'browser_egress' });
  assert.equal(state.starts.length, 1);
  assert.equal(fixture.usernames.size, 1);
});

test('an HTTP failure from the neutral verifier is separate from a proxy CONNECT failure', async t => {
  const { startSession } = await import('../browser.mjs');
  const fixture = await setup(t, { unavailableLeases: 1 });
  await assert.rejects(startSession({ ...fixture.request(1), url: watchUrl }, {
    config: { ...fixture.config, fallback711Proxy: mock711Proxy }, enableAllocatorFailover: true,
    allocatorRequest: () => assert.fail('The proxy connected and the verifier response is ambiguous'),
  }), { category: 'PROXY_UNAVAILABLE', httpStatus: 503, responseFrom: 'egress_probe' });
  assert.equal(fixture.usernames.size, 1);
});

test('proxy CONNECT cooldown remains available during extraction after Chrome closes', async t => {
  const { startSession } = await import('../browser.mjs');
  const fixture = await setup(t, { connectStatus: 503, connectRetryAfter: '600' });
  const state = { starts: [], media: [], closed: 0 };
  const session = await startSession(fixture.request(1), { config: fixture.config, mcpFactory: browserFactory(state) });
  t.after(() => session.close());
  const began = Date.now();
  await assert.rejects(throughTunnel(session.ready.proxyUrl, 'https://source.invalid/watch'));
  assert.ok(session.proxyRetryAfter(503) >= began + 600000);
  assert.equal(session.proxyRetryAfter(404), null);
});

test('verified egress is emitted before bootstrap and bootstrap failure cleans up', async t => {
  const { startSession } = await import('../browser.mjs');
  const fixture = await setup(t);
  const events = [];
  const input = fixture.request(1);
  let relay;
  await assert.rejects(startSession(input, { config: fixture.config,
    onEvent: (event, data) => events.push({ event, data }),
    mcpFactory: async options => {
      relay = options.proxyUrl;
      assert.equal(events.length, 1);
      throw new Error('private upstream credentials must not escape');
    } }), { category: 'BROWSER_UNAVAILABLE' });
  assert.equal(events[0].event, 'lease_verified');
  assert.match(events[0].data.egressFingerprint, /^[a-f0-9]{64}$/);
  await assert.rejects(stat(input.profileDir), { code: 'ENOENT' });
  await assert.rejects(through(relay, fixture.mediaUrl), { code: 'ECONNREFUSED' });
});

test('an existing profile is not reused or deleted', async t => {
  const { startSession } = await import('../browser.mjs');
  const fixture = await setup(t);
  const input = { ...fixture.request(1), profileDir: fixture.root };
  await assert.rejects(startSession(input, { config: fixture.config }), { category: 'BROWSER_CONFIG' });
  assert.equal((await stat(fixture.root)).isDirectory(), true);
  assert.equal(fixture.usernames.size, 0);
});

test('a repeated close waits for profile cleanup before direct transfer', async t => {
  const { startSession } = await import('../browser.mjs');
  const fixture = await setup(t);
  const input = fixture.request(1);
  const state = { starts: [], media: [], closed: 0 };
  const session = await startSession(input, { config: fixture.config, mcpFactory: browserFactory(state) });
  const firstClose = session.close();
  try {
    await session.close();
    await assert.rejects(stat(input.profileDir), { code: 'ENOENT' });
  } finally { await firstClose; }
});

test('cancelling bootstrap closes its browser, relay and profile', async t => {
  const { startSession } = await import('../browser.mjs');
  const fixture = await setup(t);
  const input = fixture.request(1);
  const controller = new AbortController();
  let began;
  const navigating = new Promise(resolve => { began = resolve; });
  const state = { starts: [], media: [], closed: 0, navigationDelay: 80, onNavigate: began };
  const starting = startSession(input, { config: fixture.config,
    mcpFactory: browserFactory(state), signal: controller.signal });
  await navigating;
  controller.abort();
  let unexpectedSession;
  try {
    await assert.rejects(starting.then(session => { unexpectedSession = session; return session; }),
      { category: 'SESSION_CANCELLED' });
  } finally { await unexpectedSession?.close(); }
  assert.equal(state.closed, 1);
  await assert.rejects(stat(input.profileDir), { code: 'ENOENT' });
  await assert.rejects(through(state.starts[0].proxyUrl, fixture.mediaUrl), { code: 'ECONNREFUSED' });
});

test('failed browser cleanup retains its profile while disconnecting the source proxy', async t => {
  const { startSession } = await import('../browser.mjs');
  const { SessionError } = await import('../proxy.mjs');
  const fixture = await setup(t);
  const input = fixture.request(1);
  const state = { starts: [], media: [], closed: 0, closeError: new SessionError('BROWSER_CLEANUP') };
  await assert.rejects(startSession(input, { config: fixture.config, mcpFactory: browserFactory(state) }),
    { category: 'BROWSER_CLEANUP', phase: 'stop_browser' });
  assert.equal((await stat(input.profileDir)).isDirectory(), true);
  await assert.rejects(through(state.starts[0].proxyUrl, fixture.mediaUrl), { code: 'ECONNREFUSED' });
});

test('a stalled cookie HEAD response does not prevent using its captured request headers', async t => {
  const { startSession } = await import('../browser.mjs');
  const fixture = await setup(t);
  const state = { starts: [], media: [], closed: 0, stallHead: true };
  const controller = new AbortController();
  const guard = setTimeout(() => controller.abort(), 6000);
  let session;
  try {
    session = await startSession(fixture.request(1), { config: fixture.config,
      mcpFactory: browserFactory(state), signal: controller.signal });
    assert.match(await readFile(session.ready.cookieFile, 'utf8'), /httponly\tsecret1/);
  } finally { clearTimeout(guard); await session?.close(); }
});

test('cookie handoff includes HttpOnly cookies even after a busy source loads many resources', async t => {
  const { startSession } = await import('../browser.mjs');
  const fixture = await setup(t);
  const state = { starts: [], media: [], closed: 0, priorRequests: 150 };
  const session = await startSession(fixture.request(1), { config: fixture.config, mcpFactory: browserFactory(state) });
  t.after(() => session.close());
  assert.match(await readFile(session.ready.cookieFile, 'utf8'), /httponly\tsecret1/);
});
