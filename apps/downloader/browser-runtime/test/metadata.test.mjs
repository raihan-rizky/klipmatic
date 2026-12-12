import assert from 'node:assert/strict';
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
