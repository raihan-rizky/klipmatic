import assert from 'node:assert/strict';
import { Response } from 'undici';
import { test } from 'node:test';

test('missing metadata stays unknown instead of inventing public availability or duration', async () => {
  const { metadataFromInfo } = await import('../metadata.mjs');
  assert.deepEqual(metadataFromInfo({ basic_info: { title: 'A video' } }), {
    title: 'A video', channel: null, duration_sec: null, availability: null,
    thumbnail_url: null, provider: 'youtubei.js',
  });
});

test('unlisted and private metadata never become a public cache candidate', async () => {
  const { metadataFromInfo } = await import('../metadata.mjs');
  for (const [flags, expected] of [[{ is_unlisted: true }, 'unlisted'], [{ is_private: true }, 'private']]) {
    const result = metadataFromInfo({ basic_info: { title: 'A video', duration: 123, ...flags } });
    assert.equal(result.availability, expected);
    assert.equal(result.duration_sec, 123);
  }
});

test('upstream retry delay is normalized without exposing headers', async () => {
  const { sourceHttpError } = await import('../metadata.mjs');
  assert.equal(typeof sourceHttpError, 'function');
  const delta = sourceHttpError(new Response('', { status: 429, headers: { 'retry-after': '600' } }), 0);
  assert.equal(delta.retryAfterEpochMs, 600000);
  const date = sourceHttpError(new Response('', { status: 429, headers: { 'retry-after': 'Thu, 01 Jan 1970 00:20:00 GMT' } }), 0);
  assert.equal(date.retryAfterEpochMs, 1200000);
  const invalid = sourceHttpError(new Response('', { status: 429, headers: { 'retry-after': 'private-header' } }), 0);
  assert.equal(invalid.retryAfterEpochMs, null);
  assert.equal(JSON.stringify(invalid).includes('private-header'), false);
});

test('the metadata adapter reports an explicit login or permission refusal', async () => {
  const { sourceHttpError } = await import('../metadata.mjs');
  for (const status of [401, 403]) {
    const error = sourceHttpError(new Response('', { status, headers: { 'retry-after': '600' } }), 0);
    assert.equal(error.category, 'SOURCE_RESTRICTED');
    assert.equal(error.httpStatus, status);
    assert.equal(error.retryAfterEpochMs, 600000);
  }
});

test('the metadata adapter refuses details returned with a playback restriction', async () => {
  const { metadataFromInfo } = await import('../metadata.mjs');
  for (const status of ['LOGIN_REQUIRED', 'AGE_CHECK_REQUIRED', 'UNPLAYABLE']) {
    assert.throws(() => metadataFromInfo({ playability_status: { status },
      basic_info: { title: 'Blocked', duration: 123, is_private: false, is_unlisted: false } }),
    { category: 'SOURCE_RESTRICTED', responseFrom: 'source' });
  }
});
