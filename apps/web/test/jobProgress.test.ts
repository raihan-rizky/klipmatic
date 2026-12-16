import { describe, expect, test } from 'vitest'
import { progressLabel } from '../components/jobProgressLabel'

describe('progressLabel', () => {
  test.each([[1,60],[2,300]])('scheduled attempt %i has a bounded countdown', (attempt,seconds) => {
    const now=Date.parse('2026-12-12T12:00:00Z')
    const label=progressLabel({status:'queued',progress:0,errorCode:'SOURCE_BLOCKED',attempts:attempt,
      maxAttempts:3,runAfter:new Date(now+seconds*1000).toISOString(),phase:'retry_wait'},now)
    expect(label).toContain(`Mencoba ulang (${attempt+1}/3)`)
    expect(label).toContain(`${seconds} detik`)
  })
  test('first browser startup says it is preparing the video', () => {
    expect(progressLabel({status:'running',progress:0,errorCode:null,phase:'preparing',attempts:1})).toBe('Menyiapkan video')
  })
  test.each(['SOURCE_BLOCKED','TRANSCRIBE_FAILED','WORKER_LOST'])('exhausted %s does not promise automatic recovery', errorCode => {
    expect(progressLabel({status:'dead',progress:0,errorCode,attempts:3,maxAttempts:3}))
      .not.toMatch(/sedang mencoba|sedang dijalankan ulang|beberapa menit/)
  })
  test('antre', () => {
    expect(progressLabel({ status: 'queued', progress: 0, errorCode: null })).toBe(
      'Menunggu giliran...',
    )
  })

  test('berjalan menampilkan persentase', () => {
    expect(progressLabel({ status: 'running', progress: 42, errorCode: null })).toBe(
      'Memproses... 42%',
    )
  })

  test.each([[1, 'Sedang diproses'], [2, 'Mencoba ulang (2/3)']])('running attempt %i omits unmeasured progress', (attempts, label) => {
    expect(progressLabel({ status: 'running', progress: 0, errorCode: null, attempts })).toBe(label)
  })

  test('selesai', () => {
    expect(progressLabel({ status: 'done', progress: 100, errorCode: null })).toBe('Selesai')
  })

  test('gagal menampilkan pesan Indonesia, bukan kode', () => {
    const label = progressLabel({
      status: 'failed',
      progress: 30,
      errorCode: 'SOURCE_GEOBLOCKED',
    })
    expect(label).toContain('wilayah tertentu')
    expect(label).not.toContain('SOURCE_GEOBLOCKED')
  })

  test('dead diperlakukan seperti gagal', () => {
    const label = progressLabel({
      status: 'dead',
      progress: 10,
      errorCode: 'TRANSCRIBE_FAILED',
    })
    expect(label).not.toContain('TRANSCRIBE_FAILED')
    expect(label.length).toBeGreaterThan(10)
  })

  test('gagal tanpa kode tetap memberi kalimat yang bisa dibaca', () => {
    expect(
      progressLabel({ status: 'failed', progress: 0, errorCode: null }).length,
    ).toBeGreaterThan(10)
  })
})
