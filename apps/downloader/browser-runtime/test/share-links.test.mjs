import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveShareUrl } from '../share-links.mjs';

const proxy = 'http://127.0.0.1:12345';
const short = 'https://vt.tiktok.com/ZSabcdef/';
const full = 'https://www.tiktok.com/@creator/video/7123456789012345678';

test('resolves only same-platform redirects over the leased dispatcher', async () => {
  const visited = [];
  const signal = AbortSignal.timeout(3000);
  const request = async (url, options) => {
    visited.push(url.href);
    assert.equal(options.redirect, 'manual');
    assert.equal(options.signal, signal);
    assert.ok(options.dispatcher);
    return Response.redirect(visited.length === 1 ? 'https://www.tiktok.com/t/abc123/' : full + '?tracking=private');
  };
  assert.equal(await resolveShareUrl(short, proxy, signal, request), full);
  assert.deepEqual(visited, [short, 'https://www.tiktok.com/t/abc123/']);
  assert.equal(await resolveShareUrl(full, proxy, signal, request), full);
  assert.equal(visited.length, 2);
});

test('normalizes a TikTok mobile destination into an extractor URL', async () => {
  const final = await resolveShareUrl(short, proxy, undefined,
    async () => Response.redirect('https://m.tiktok.com/v/7123456789012345678.html?tracking=1'));
  assert.equal(final, 'https://www.tiktok.com/share/video/7123456789012345678');
});

test('recognizes Facebook short watch links and reel shares', async () => {
  for (const url of ['https://fb.watch/ABcd123/', 'https://www.facebook.com/share/r/Abc123/']) {
    const final = await resolveShareUrl(url, proxy, undefined,
      async () => Response.redirect('https://m.facebook.com/reel/123456/?tracking=1'));
    assert.equal(final, 'https://www.facebook.com/watch/?v=123456');
  }
});

test('stops at loops, outside origins, credentials, login pages and unrelated videos', async () => {
  for (const target of [short, 'http://127.0.0.1:8000/', 'https://www.tiktok.com.evil.test/t/abc123/',
    'https://www.tiktok.com:8443/t/abc123/', 'https://user@www.tiktok.com/t/abc123/',
    'https://www.tiktok.com/login', 'https://www.facebook.com/reel/123456']) {
    let calls = 0;
    await assert.rejects(resolveShareUrl(short, proxy, undefined, async () => {
      calls++;
      return Response.redirect(target);
    }), { category: 'SOURCE_UNSUPPORTED' });
    assert.equal(calls, 1);
  }
});

test('bounds a chain of unique redirects', async () => {
  let calls = 0;
  await assert.rejects(resolveShareUrl(short, proxy, undefined, async () =>
    Response.redirect('https://vt.tiktok.com/next' + ++calls + '/')), { category: 'SOURCE_UNSUPPORTED' });
  assert.equal(calls, 4);
});

test('preserves upstream throttling for the existing worker backoff', async () => {
  await assert.rejects(resolveShareUrl(short, proxy, undefined, async () =>
    new Response(null, { status: 429, headers: { 'retry-after': '120' } })),
  error => error.category === 'SOURCE_HTTP' && error.httpStatus === 429 && error.retryAfterEpochMs > Date.now());
});
