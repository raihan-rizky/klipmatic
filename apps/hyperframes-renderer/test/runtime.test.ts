import { describe, expect, test } from 'vitest'
import { createResourcePolicy } from '../src/resourcePolicy'
import { validateRenderProbe } from '../src/probe'

describe('renderer boundaries', () => {
  const allows = createResourcePolicy('http://127.0.0.1:4100', '/bundle/task-1/', new Set(['index.html', 'compositions/intro.html', 'assets/logo.png', 'runtime/gsap.min.js']))

  test('allows only staged files in this job namespace', () => {
    expect(allows('http://127.0.0.1:4100/bundle/task-1/index.html')).toBe(true)
    expect(allows('http://127.0.0.1:4100/bundle/task-1/compositions/intro.html')).toBe(true)
    for (const url of ['http://127.0.0.1:4100/bundle/task-2/index.html', 'http://127.0.0.1:4100/render', 'http://127.0.0.1:4100/bundle/task-1/missing.png', 'http://localhost:4100/bundle/task-1/index.html', 'https://example.com/logo.png', 'http://169.254.169.254/latest/meta-data/', 'file:///etc/passwd']) expect(allows(url)).toBe(false)
  })

  test('denies traversal and encoded resource ambiguity', () => {
    for (const path of ['../task-2/index.html', '%2e%2e/index.html', 'compositions/%2fintro.html', 'index.html?redirect=https://example.com', 'assets/logo.png#fragment']) expect(allows(`http://127.0.0.1:4100/bundle/task-1/${path}`)).toBe(false)
  })

  test('checks actual encoded output before publication', () => {
    const output = { width: 1080, height: 1080, fps: 30 as const, duration: 15 as const }
    const valid = { width: 1080, height: 1080, fps: 30, duration: 15, codec: 'h264', pixelFormat: 'yuv420p', hasAudio: false }
    expect(() => validateRenderProbe(valid, output)).not.toThrow()
    for (const change of [{ width: 1920 }, { fps: 24 }, { duration: 14.9 }, { codec: 'vp9' }, { pixelFormat: 'yuv444p' }, { hasAudio: true }]) expect(() => validateRenderProbe({ ...valid, ...change }, output)).toThrow()
  })
})
