import { describe, expect, test } from 'vitest'
import { normalizeSourceUrl, UnsupportedUrlError } from '../src/url'

describe('YouTube', () => {
  const ID = 'dQw4w9WgXcQ'
  const variants = [
    `https://www.youtube.com/watch?v=${ID}`,
    `https://youtube.com/watch?v=${ID}&t=42s`,
    `https://m.youtube.com/watch?v=${ID}`,
    `https://youtu.be/${ID}`,
    `https://youtu.be/${ID}?t=42`,
    `https://www.youtube.com/shorts/${ID}`,
    `https://www.youtube.com/live/${ID}`,
    `https://www.youtube.com/embed/${ID}`,
    `youtube.com/watch?v=${ID}`,
  ]

  test.each(variants)('semua varian menghasilkan external_id sama: %s', (url) => {
    const r = normalizeSourceUrl(url)
    expect(r.kind).toBe('youtube')
    expect(r.externalId).toBe(ID)
  })

  test('provisionalPublic true', () => {
    expect(normalizeSourceUrl(variants[0]!).provisionalPublic).toBe(true)
  })

  test('menyimpan URL asli apa adanya', () => {
    const url = `https://youtu.be/${ID}?t=42`
    expect(normalizeSourceUrl(url).urlOriginal).toBe(url)
  })

  test('menolak ID dengan panjang salah', () => {
    expect(() => normalizeSourceUrl('https://youtu.be/tooshort')).toThrow(UnsupportedUrlError)
  })
})

describe('TikTok', () => {
  test('URL lengkap', () => {
    const r = normalizeSourceUrl('https://www.tiktok.com/@user/video/7123456789012345678')
    expect(r.kind).toBe('tiktok')
    expect(r.externalId).toBe('7123456789012345678')
    expect(r.provisionalPublic).toBe(true)
  })

  test.each(['vm.tiktok.com', 'vt.tiktok.com', 'www.tiktok.com/t'])('accepts %s share links', (host) => {
    const result = normalizeSourceUrl('Bagikan video ini\nhttps://' + host + '/ZSABCDEF/?_t=123')
    expect(result).toMatchObject({
      kind: 'tiktok', externalId: 'short:' + host + '/ZSABCDEF', provisionalPublic: false,
      urlOriginal: 'https://' + host + '/ZSABCDEF/',
    })
  })

  test.each(['m.tiktok.com/v/7123456789012345678.html', 'tiktok.com/share/video/7123456789012345678',
    'www.tiktok.com/embed/v2/7123456789012345678', 'www.tiktok.com/player/v1/7123456789012345678'])('mobile and embed %s', url => {
    expect(normalizeSourceUrl(url)).toMatchObject({
      kind: 'tiktok', externalId: '7123456789012345678', urlOriginal: 'https://www.tiktok.com/share/video/7123456789012345678',
    })
  })
})

test.each([
  ['instagram.com/reel/AbC-12_/?igsh=a', 'instagram:AbC-12_'],
  ['https://www.instagram.com/user/p/AbC-12_/', 'instagram:AbC-12_'],
  ['https://m.facebook.com/watch/?v=123456', 'facebook:123456'],
  ['facebook.com/user/videos/123456/', 'facebook:123456'],
  ['facebook.com/reel/123456', 'facebook:123456'],
  ['facebook.com/share/v/AbC123/', 'facebook:short:www.facebook.com/share/v/AbC123'],
  ['fb.watch/AbC123/', 'facebook:short:fb.watch/AbC123'],
  ['https://x.com/creator/status/123456?s=46', 'twitter:123456'],
  ['mobile.twitter.com/creator/status/123456/video/2', 'twitter:123456/video/2'],
  ['https://player.vimeo.com/video/123456', 'vimeo:123456'],
  ['https://vimeo.com/123456', 'vimeo:123456'],
])('namespaces the source identity for %s', (url, externalId) => {
  expect(normalizeSourceUrl(url)).toMatchObject({ kind: 'other', externalId, provisionalPublic: false })
})

test.each([
  'https://www.tiktok.com/@profile', 'https://vm.tiktok.com.evil.test/ZSABCDEF/',
  'https://evil.test@vt.tiktok.com/ZSABCDEF/', 'https://vm.tiktok.com:8443/ZSABCDEF/',
  'https://vm.tiktok.com/ZSABCDEF/extra', 'https://www.instagram.com/reels/audio/123456/',
  'https://facebook.com/groups/123456', 'https://x.com/profile', 'https://vimeo.com/channels/staffpicks',
  'https://example.com/redirect?url=https://vm.tiktok.com/ZSABCDEF/',
  'https://vt.tiktok.com/token1/ https://vimeo.com/123456',
  'https://vt.tiktok.com/token1/?tracking=1\nhttps://vimeo.com/123456',
  'https://vt.tiktok.com/token1/?tracking=1,https://vimeo.com/123456',
  'https://www.player.vimeo.com/video/123456',
])('rejects non-video and ambiguous links %s', url => {
  expect(() => normalizeSourceUrl(url)).toThrow(UnsupportedUrlError)
})

describe('Google Drive', () => {
  const ID = '1A2b3C4d5E6f7G8h9I0jKlMnOpQrStUv'

  test.each([
    `https://drive.google.com/file/d/${ID}/view?usp=sharing`,
    `https://drive.google.com/open?id=${ID}`,
    `https://drive.google.com/uc?id=${ID}&export=download`,
  ])('varian menghasilkan id sama: %s', (url) => {
    const r = normalizeSourceUrl(url)
    expect(r.kind).toBe('gdrive')
    expect(r.externalId).toBe(ID)
  })

  test('gdrive selalu dianggap privat', () => {
    expect(normalizeSourceUrl(`https://drive.google.com/open?id=${ID}`).provisionalPublic).toBe(
      false,
    )
  })
})

describe('penolakan', () => {
  test.each(['', '   ', 'bukan-url', 'ftp://x.com/a', 'https://example.com/video.mp4'])(
    'menolak %s',
    (url) => {
      expect(() => normalizeSourceUrl(url)).toThrow(UnsupportedUrlError)
    },
  )

  test('error membawa kode SOURCE_UNSUPPORTED', () => {
    try {
      normalizeSourceUrl('bukan-url')
      expect.unreachable('seharusnya melempar')
    } catch (e) {
      expect((e as UnsupportedUrlError).code).toBe('SOURCE_UNSUPPORTED')
    }
  })
})
