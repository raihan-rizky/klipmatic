import { expect, test, vi } from 'vitest'
import type { RenderJob } from '../src/queue'

test('SIGTERM stops new claims and lets a one-attempt export finish', async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://example.invalid/test')
  vi.stubEnv('HYPERFRAMES_RENDERER_URL', 'http://renderer:9020')
  vi.stubEnv('HYPERFRAMES_RENDERER_URLS', '')
  vi.stubEnv('HYPERFRAMES_PREVIEW_ORIGIN', '')
  const job = {
    id: '9c091fbc-a7b0-41cd-a240-9f374bc29791', workerId: 'lane', attempts: 1,
    maxAttempts: 1, type: 'hyperframes_export', remainingMs: 10_000,
  } as RenderJob
  let started!: (signal: AbortSignal) => void
  const running = new Promise<AbortSignal>(resolve => { started = resolve })
  let finish!: () => void
  const finished = new Promise<void>(resolve => { finish = resolve })
  const completed = vi.fn()
  const claim = vi.fn().mockResolvedValueOnce(job).mockResolvedValue(null)
  const fail = vi.fn().mockResolvedValue({ status: 'failed' })
  const sql = Object.assign(vi.fn(async (query: TemplateStringsArray) =>
    query[0]?.startsWith('select status,error_code') ? [{ status: 'done' }] : []), {
    array: (items: string[]) => items, end: vi.fn(async () => {}),
  })
  vi.doMock('postgres', () => ({ default: () => sql }))
  vi.doMock('../src/queue', async importOriginal => ({
    ...await importOriginal<typeof import('../src/queue')>(),
    claimRenderJob: claim, startHeartbeat: () => () => {}, failRenderJob: fail,
  }))
  vi.doMock('../src/renderer', () => ({ rendererClient: () => ({}), checkRenderer: async () => true }))
  vi.doMock('../src/storage', () => ({ storageFromEnv: () => ({}) }))
  vi.doMock('../src/cleanup', () => ({ cleanArtifacts: async () => {} }))
  vi.doMock('../src/coordinator', () => ({
    processHyperframeJob: async (_sql: unknown, _job: RenderJob, { signal }: { signal: AbortSignal }) => {
      started(signal)
      await finished
      signal.throwIfAborted()
      completed()
    },
  }))
  const originalTerm = new Set(process.listeners('SIGTERM'))
  const originalInt = new Set(process.listeners('SIGINT'))
  const worker = import('../src/main')
  try {
    await running
    const terminate = process.listeners('SIGTERM').find(listener => !originalTerm.has(listener))
    expect(terminate).toBeDefined()
    terminate?.('SIGTERM')
    finish()
    await worker
    expect(completed).toHaveBeenCalledOnce()
    expect(fail).not.toHaveBeenCalled()
    expect(claim).toHaveBeenCalledOnce()
  } finally {
    finish()
    for (const [signal, original] of [['SIGTERM', originalTerm], ['SIGINT', originalInt]] as const) {
      for (const listener of process.listeners(signal)) {
        if (!original.has(listener)) process.removeListener(signal, listener)
      }
    }
    vi.unstubAllEnvs()
  }
})
