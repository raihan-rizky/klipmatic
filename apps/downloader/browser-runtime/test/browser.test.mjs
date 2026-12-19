import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
        return through(options.proxyUrl, url);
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
          const { body } = await through(options.proxyUrl, args.url);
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
  { category: 'SOURCE_RESTRICTED', responseFrom: 'source', phase: 'source_context' });
  assert.equal(state.watchHeadCount ?? 0, 0);
  assert.equal(state.closed, 1);
});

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

test('an egress mismatch cleans up before a distinct lease and a clean Chrome profile are used', async t => {
  const { startSession } = await import('../browser.mjs');
  const fixture = await setup(t);
  const input = fixture.request(1);
  const state = { starts: [], media: [], closed: 0, egressUrl: fixture.config.egressUrl, badEgressBrowsers: 1 };
  const recreate = browserFactory(state);
  const events = [];
  const marker = join(input.profileDir, 'browser-owned');
  const session = await startSession(input, {
    config: fixture.config,
    onEvent: (event, data) => events.push({ event, data }),
    mcpFactory: async options => {
      if (!state.starts.length) await writeFile(marker, 'first');
      else {
        assert.equal(state.closed, 1);
        assert.equal(options.deadlineEpochMs, state.starts[0].deadlineEpochMs);
        await assert.rejects(stat(marker), { code: 'ENOENT' });
        await assert.rejects(through(state.starts[0].proxyUrl, fixture.mediaUrl), { code: 'ECONNREFUSED' });
      }
      return recreate(options);
    },
  });
  t.after(() => session.close());
  assert.equal(fixture.usernames.size, 2);
  assert.equal(state.closed, 2);
  assert.deepEqual(events.map(({ event }) => event), ['lease_verified', 'bootstrap_retry', 'lease_verified']);
  assert.equal(events[1].data.phase, 'browser_egress');
  assert.notEqual(events[0].data.egressFingerprint, session.ready.egressFingerprint);
  assert.equal(events[2].data.egressFingerprint, session.ready.egressFingerprint);
});

test('a failed initial allocation and a Chrome egress failure consume both lease slots', async t => {
  const { startSession } = await import('../browser.mjs');
  const fixture = await setup(t, { unavailableLeases: 1 });
  const input = fixture.request(1);
  const state = { starts: [], media: [], closed: 0, egressUrl: fixture.config.egressUrl, badEgressBrowsers: 1 };
  const events = [];
  await assert.rejects(startSession(input, {
    config: fixture.config, mcpFactory: browserFactory(state),
    onEvent: (event, data) => events.push({ event, data }),
  }), { category: 'PROXY_UNAVAILABLE', phase: 'browser_egress' });
  assert.equal(fixture.usernames.size, 2);
  assert.equal(state.closed, 1);
  assert.deepEqual(events.map(({ event }) => event), ['bootstrap_retry', 'lease_verified']);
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
