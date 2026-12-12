import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { through, upstream } from './fixtures.mjs';

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'klipmatic-browser-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const server = await upstream(t);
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
    const context = { document, location, navigator: { userAgent: 'test-browser-ua' },
      fetch: async (url, init = {}) => {
        if (state.stallHead && init.method === 'HEAD') {
          return new Promise((_, reject) => init.signal?.addEventListener('abort',
            () => reject(new Error('fixture HEAD timeout')), { once: true }));
        }
        return through(options.proxyUrl, url);
      }, AbortSignal, MutationObserver: class { observe() {} },
      window: {}, setInterval: () => 1 };
    state.media.push(media);
    return {
      async tool(name, args) {
        if (name === 'list_pages') return { content: [{ type: 'text', text: '1: about:blank [selected]' }] };
        if (name === 'navigate_page') {
          state.onNavigate?.();
          if (state.navigationDelay) await new Promise(resolve => setTimeout(resolve, state.navigationDelay));
          location.href = args.url;
          document.body.innerText = (await through(options.proxyUrl, args.url)).body;
          return { content: [{ type: 'text', text: 'navigated' }] };
        }
        if (name === 'evaluate_script') {
          const result = await runInNewContext(`(${args.function})()`, context);
          return { content: [{ type: 'text', text: '```json\n' + JSON.stringify(result) + '\n```' }] };
        }
        if (name === 'list_network_requests') {
          const entries = Array.from({ length: state.priorRequests ?? 0 }, (_, i) =>
            `reqid=${i + 2} GET ${location.href}/asset/${i} [success - 200]`);
          entries.push(`reqid=1 HEAD ${location.href} [success - 200]`);
          const start = (args.pageIdx ?? 0) * (args.pageSize ?? entries.length);
          return { content: [{ type: 'text', text: entries.slice(start, start + (args.pageSize ?? entries.length)).join('\n') }] };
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

test('close releases browser, relay, profile and cookie file and pauses playback', async t => {
  const { startSession } = await import('../browser.mjs');
  const fixture = await setup(t);
  const state = { starts: [], media: [], closed: 0 };
  const input = fixture.request(1);
  const session = await startSession(input, { config: fixture.config, mcpFactory: browserFactory(state) });
  assert.equal(state.media[0].paused, true);
  assert.equal(state.media[0].autoplay, false);
  await session.close();
  await session.close();
  assert.equal(state.closed, 1);
  await assert.rejects(stat(input.profileDir), { code: 'ENOENT' });
  await assert.rejects(through(session.ready.proxyUrl, fixture.mediaUrl), { code: 'ECONNREFUSED' });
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

test('a repeated close waits for browser exit and profile cleanup before direct transfer', async t => {
  const { startSession } = await import('../browser.mjs');
  const fixture = await setup(t);
  const input = fixture.request(1);
  const state = { starts: [], media: [], closed: 0, closeDelay: 80 };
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
  const session = await startSession(input, { config: fixture.config, mcpFactory: browserFactory(state) });
  await assert.rejects(session.close(), { category: 'BROWSER_CLEANUP' });
  assert.equal((await stat(input.profileDir)).isDirectory(), true);
  await assert.rejects(through(session.ready.proxyUrl, fixture.mediaUrl), { code: 'ECONNREFUSED' });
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
