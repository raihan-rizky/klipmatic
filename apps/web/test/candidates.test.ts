import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import type postgres from 'postgres'
import { freshDb, makeUser } from '../../../packages/db/test/helpers'

// Halaman proyek adalah server component: dua ketergantungan infrastrukturnya
// diganti supaya yang diuji tinggal perakitan tampilannya. `sql` diambil lewat
// getter karena factory mock dievaluasi sebelum beforeAll sempat berjalan.
const infra = vi.hoisted(() => ({
  user: null as { id: string } | null,
  sql: null as unknown as postgres.Sql,
}))
vi.mock('@/lib/db', () => ({
  get sql() {
    return infra.sql
  },
}))
vi.mock('@/lib/r2', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/r2')>(),
  signedR2Get: async (key: string) => `https://r2.test/${key}`,
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }))
vi.mock('@/lib/supabase/server', () => ({
  supabaseServer: async () => ({
    auth: { getUser: async () => ({ data: { user: infra.user } }) },
  }),
}))
// renderToStaticMarkup tidak menjalankan App Router client boundary. Leaf ini
// hanya melakukan polling browser, jadi dimock agar test tetap fokus pada
// perakitan server page.
vi.mock('@/components/PreviewRenderRefresh', () => ({
  PreviewRenderRefresh: () => null,
}))

import ProjectError from '../app/projects/[id]/error'
import ProjectPage from '../app/projects/[id]/page'
import { GET as getPortrait } from '../app/api/candidates/[id]/preview-file/route'
import { GET as getThumbnail } from '../app/api/candidates/[id]/thumbnail/route'
import { GET as getSource } from '../app/api/candidates/[id]/source-file/route'
import { CandidateList } from '../components/CandidateList'
import * as candidateLib from '../lib/candidates'
import { loadCandidatePreviewJob, requestCandidatePreview } from '../lib/candidatePreviewJobs'
import {
  CandidateNotFoundError,
  formatRange,
  listCandidates,
  loadCandidateThumbnail,
  projectViewState,
} from '../lib/candidates'

let sql: postgres.Sql
let alice: string
let bob: string
let projectId: string
let projectKosongId: string
let projectTopId: string

test('pressing Play concurrently shares one candidate render and preserves the project pipeline', async () => {
  const [candidate] = await sql`insert into clip_candidates
    (project_id, start_sec, end_sec, score, title, hook_text, transcript_slice, preview_status)
    values (${projectId}, 15, 31, 0.1, 'Deferred', 'Hook', 'Transcript', 'deferred') returning id`
  const candidateId = String(candidate!.id)
  try {
    await expect(requestCandidatePreview(sql, bob, candidateId)).rejects.toBeInstanceOf(CandidateNotFoundError)
    expect(await loadCandidatePreviewJob(sql, alice, candidateId)).toMatchObject({ status: 'deferred', jobId: null })
    const presses = await Promise.all([requestCandidatePreview(sql, alice, candidateId), requestCandidatePreview(sql, alice, candidateId)])
    expect(presses[0]).toMatchObject({ candidateId, status: 'pending', jobId: expect.any(String) })
    expect(presses[1]?.jobId).toBe(presses[0]?.jobId)
    const jobs = await sql`select type, priority from jobs where project_id = ${projectId} and payload->>'candidate_id' = ${candidateId}`
    expect(jobs).toEqual([{ type: 'render_candidate_preview', priority: 10 }])
    await sql`update jobs set status = 'failed' where id = ${presses[0]!.jobId}`
    expect(await loadCandidatePreviewJob(sql, alice, candidateId)).toMatchObject({ status: 'failed' })
    const retry = await requestCandidatePreview(sql, alice, candidateId)
    expect(retry.jobId).not.toBe(presses[0]?.jobId)
    await sql`update clip_candidates set preview_status = 'ready', preview_r2_key = 'previews/test.mp4' where id = ${candidateId}`
    expect(await requestCandidatePreview(sql, alice, candidateId)).toMatchObject({
      status: 'ready',
      url: '/api/candidates/' + candidateId + '/preview-file',
    })
  } finally {
    await sql`delete from jobs where payload->>'candidate_id' = ${candidateId}`
    await sql`delete from clip_candidates where id = ${candidateId}`
  }
})

test('a candidate covered by an active preview batch joins that job', async () => {
  const [candidate] = await sql`select id from clip_candidates where project_id=${projectId} order by score desc limit 1`
  const id = String(candidate!.id)
  const [batch] = await sql`insert into jobs(type, project_id, user_id, payload, status)
    values ('render_previews', ${projectId}, ${alice}, '{}', 'queued') returning id`
  try {
    const before = await loadCandidatePreviewJob(sql, alice, id)
    expect(before).toMatchObject({ status: 'pending', jobId: batch!.id })
    expect(await requestCandidatePreview(sql, alice, id)).toEqual(before)
    expect(await sql`select id from jobs where type='render_candidate_preview' and payload->>'candidate_id'=${id}`)
      .toHaveLength(0)
  } finally {
    await sql`delete from jobs where id=${batch!.id}`
  }
})

test('missing candidate media clears the exact stale references and permits a scoped retry', async () => {
  const [candidate, other] = await sql`insert into clip_candidates
    (project_id, start_sec, end_sec, score, title, hook_text, transcript_slice,
      preview_status, preview_r2_key, thumbnail_status, thumbnail_r2_key, analysis_evidence)
    values
      (${projectId}, 100, 120, 0.3, 'Fallback', 'Hook', 'Transcript', 'ready', 'preview.mp4', 'ready', 'thumb.webp',
        '{"origin":"transcript_fallback"}'),
      (${projectId}, 130, 150, 0.4, 'Other', 'Hook', 'Transcript', 'ready', 'preview.mp4', 'ready', 'thumb.webp', '{}')
    returning id`
  const id = String(candidate!.id)
  const otherId = String(other!.id)
  const [project] = await sql`select source_id from projects where id=${projectId}`
  const [policy] = await sql`select settings from generation_policy`
  const [segment] = await sql`insert into media_segments(source_id, start_sec, end_sec, r2_key, bytes, expires_at)
    values (${project!.source_id}, 100, 120, 'segment.mp4', 10, now()+interval '1 hour') returning id`
  const context = { params: Promise.resolve({ id }) }
  const request = new Request(`http://localhost/api/candidates/${id}`)
  const upstream = vi.fn(async () => new Response(null, { status: 404 }))
  vi.stubGlobal('fetch', upstream)
  try {
    expect(await loadCandidatePreviewJob(sql, alice, id, true)).toMatchObject({ status: 'ready', sourceReady: true })
    expect(await loadCandidatePreviewJob(sql, alice, id, false)).not.toHaveProperty('sourceReady')
    expect((await listCandidates(sql, alice, projectId)).find(candidate => candidate.id === id)?.analysisOrigin)
      .toBe('transcript_fallback')
    infra.user = { id: bob }
    expect((await getPortrait(request, context)).status).toBe(404)
    expect((await getSource(request, context)).status).toBe(404)
    expect(upstream).not.toHaveBeenCalled()
    infra.user = { id: alice }
    await sql`update generation_policy set settings=jsonb_set(jsonb_set(settings,'{registered,preview}','false'),
      '{registered,export}','false')`
    expect((await getSource(request, context)).status).toBe(401)
    expect(upstream).not.toHaveBeenCalled()
    await sql`update generation_policy set settings=${sql.json(policy!.settings)}`
    upstream.mockImplementationOnce(async () => {
      await sql`update clip_candidates set preview_r2_key='replacement.mp4' where id=${id}`
      return new Response(null, { status: 404 })
    })
    expect((await getPortrait(request, context)).status).toBe(404)
    expect((await sql`select preview_r2_key from clip_candidates where id=${id}`)[0]?.preview_r2_key).toBe('replacement.mp4')
    expect((await getPortrait(request, context)).status).toBe(404)
    expect((await getThumbnail(request, context)).status).toBe(404)
    expect((await getSource(request, context)).status).toBe(404)
    expect(await sql`select id from media_segments where id=${segment!.id}`).toHaveLength(0)
    expect((await sql`select preview_r2_key, thumbnail_r2_key from clip_candidates where id=${id}`)[0])
      .toEqual({ preview_r2_key: null, thumbnail_r2_key: null })
    expect((await sql`select preview_r2_key, thumbnail_r2_key from clip_candidates where id=${otherId}`)[0])
      .toEqual({ preview_r2_key: 'preview.mp4', thumbnail_r2_key: 'thumb.webp' })
    const [first, joined] = await Promise.all([requestCandidatePreview(sql, alice, id), requestCandidatePreview(sql, alice, id)])
    expect(first).toMatchObject({ status: 'pending', jobId: expect.any(String) })
    expect(joined.jobId).toBe(first.jobId)
  } finally {
    infra.user = null
    vi.unstubAllGlobals()
    await sql`update generation_policy set settings=${sql.json(policy!.settings)}`
    await sql`delete from media_segments where id=${segment!.id}`
    await sql`delete from jobs where payload->>'candidate_id'=${id}`
    await sql`delete from clip_candidates where id in (${id},${otherId})`
  }
})

async function renderPage(id: string, job?: string): Promise<string> {
  const element = await ProjectPage({
    params: Promise.resolve({ id }),
    searchParams: Promise.resolve(job === undefined ? {} : { job }),
  })
  return renderToStaticMarkup(element)
}

beforeAll(async () => {
  sql = await freshDb()
  alice = await makeUser(sql, 'alice@test.id')
  bob = await makeUser(sql, 'bob@test.id')

  const [src] = await sql`
    insert into sources (kind, external_id, is_public, url_original, status, duration_sec, thumbnail_url)
    values ('youtube', 'kandidat001', true, 'https://youtu.be/x', 'ready', 600,
            'https://img.test/source.webp')
    returning id`
  const [proj] = await sql`
    insert into projects (user_id, source_id, title)
    values (${alice}, ${src!.id}, 'p') returning id`
  projectId = proj!.id as string

  const [kosong] = await sql`
    insert into projects (user_id, source_id, title)
    values (${alice}, ${src!.id}, 'belum dianalisis') returning id`
  projectKosongId = kosong!.id as string

  const [top] = await sql`
    insert into projects (user_id, source_id, title)
    values (${alice}, ${src!.id}, 'top candidates') returning id`
  projectTopId = top!.id as string

  infra.sql = sql

  // Tiap kolom teks diberi awalan berbeda supaya pemetaan kolom -> field bisa
  // dibedakan; nilai yang seragam membuat kolom tertukar tetap lolos tes.
  for (const [score, title, reason] of [
    [0.5, 'Sedang', 'alasan Sedang'],
    [0.9, 'Tinggi', 'alasan Tinggi'],
    [0.2, 'Rendah', null],
  ] as const) {
    await sql`
      insert into clip_candidates (project_id, start_sec, end_sec, score, title,
                                   hook_text, reason, transcript_slice)
      values (${projectId}, 10, 80, ${score}, ${title}, ${'hook ' + title},
              ${reason}, ${'transkrip ' + title})`
  }

  for (let index = 0; index < 12; index += 1) {
    await sql`
      insert into clip_candidates (project_id, start_sec, end_sec, score, title,
                                   hook_text, reason, transcript_slice)
      values (${projectTopId}, ${index * 20}, ${index * 20 + 15},
              ${0.99 - index * 0.01}, ${`Top ${index + 1}`},
              ${`hook top ${index + 1}`}, 'reason', 'transcript')`
  }
  const [highest] = await sql`
    select id from clip_candidates where project_id = ${projectTopId}
    order by score desc, start_sec asc limit 1`
  await sql`
    update clip_candidates set thumbnail_status = 'ready',
      thumbnail_r2_key = 'candidate-thumbnails/top.webp'
    where id = ${highest!.id}`
})
afterAll(async () => {
  await sql.end()
})

test('mengembalikan kandidat terurut dari skor tertinggi', async () => {
  const rows = await listCandidates(sql, alice, projectId)
  expect(rows.map((r) => r.title)).toEqual(['Tinggi', 'Sedang', 'Rendah'])
})

test('returns only ranked Top 10 with candidate and source fallbacks', async () => {
  const rows = await listCandidates(sql, alice, projectTopId)
  expect(rows).toHaveLength(10)
  expect(rows.map((row) => row.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  expect(rows[0]!.thumbnailUrl).toBe(`/api/candidates/${rows[0]!.id}/thumbnail`)
  expect(rows[1]!.thumbnailUrl).toBe('https://img.test/source.webp')
})

test('offers the verified source before portrait rendering and keeps it owner-scoped', async () => {
  const [candidate] = await sql`
    insert into clip_candidates (project_id, start_sec, end_sec, score, title, hook_text, transcript_slice,
      preview_status, analysis_evidence)
    values (${projectId}, 120, 145, 0.8, 'Ready source', 'Hook', 'Transcript', 'deferred',
      ${sql.json({ media: { video: { shotChanges: 2 }, audio: { leadingSilenceSec: 0.8 } } })})
    returning id`
  const candidateId = String(candidate!.id)
  const [segment] = await sql`
    insert into media_segments (source_id, start_sec, end_sec, r2_key, bytes, expires_at)
    select source_id, 120, 145, 'segments/verified.mp4', 12, now() + interval '1 hour'
    from projects where id = ${projectId}
    returning id`
  const sourceUrl = '/api/candidates/' + candidateId + '/source-file'
  try {
    const candidates = await listCandidates(sql, alice, projectId, true)
    expect(candidates.find(item => item.id === candidateId)).toMatchObject({
      sourcePreviewUrl: sourceUrl, mediaEvidence: { shotChanges: 2, leadingSilenceSec: 0.8 },
    })
    expect((await listCandidates(sql, alice, projectId)).find(item => item.id === candidateId)?.sourcePreviewUrl).toBeUndefined()
    await expect(loadCandidatePreviewJob(sql, alice, candidateId, true)).resolves.toMatchObject({
      status: 'ready', url: sourceUrl, prerendered: false,
    })
    await expect(candidateLib.loadCandidateSourceFile(sql, alice, candidateId)).resolves.toEqual({
      key: 'segments/verified.mp4', bytes: 12,
    })
    await expect(candidateLib.loadCandidateSourceFile(sql, bob, candidateId)).rejects.toBeInstanceOf(CandidateNotFoundError)

    await sql`update clip_candidates set preview_status = 'ready', preview_r2_key = 'previews/portrait.mp4' where id = ${candidateId}`
    await expect(loadCandidatePreviewJob(sql, alice, candidateId, true)).resolves.toMatchObject({
      status: 'ready', url: '/api/candidates/' + candidateId + '/preview-file',
    })

    await sql`update media_segments set expires_at = now() - interval '1 second' where id = ${segment!.id}`
    await expect(candidateLib.loadCandidateSourceFile(sql, alice, candidateId)).rejects.toBeInstanceOf(CandidateNotFoundError)
  } finally {
    await sql`delete from media_segments where id = ${segment!.id}`
    await sql`delete from clip_candidates where id = ${candidateId}`
  }
})

test('latest thumbnail job status is ownership checked', async () => {
  await sql`
    insert into jobs (type, payload, user_id, project_id, status)
    values ('prepare_thumbnails', '{}'::jsonb, ${alice}, ${projectTopId}, 'running')`
  await expect(
    candidateLib.latestThumbnailJobStatus(sql, alice, projectTopId),
  ).resolves.toBe('running')
  await expect(
    candidateLib.latestThumbnailJobStatus(sql, bob, projectTopId),
  ).resolves.toBeNull()
})

test('candidate thumbnail key is returned only for its owner when ready', async () => {
  const [candidate] = await listCandidates(sql, alice, projectTopId)
  await expect(loadCandidateThumbnail(sql, alice, candidate!.id)).resolves.toEqual({
    key: 'candidate-thumbnails/top.webp',
  })
  await expect(loadCandidateThumbnail(sql, bob, candidate!.id)).rejects.toBeInstanceOf(
    CandidateNotFoundError,
  )
})

test('candidate thumbnail rejects invalid, missing, and pending candidates', async () => {
  const candidates = await listCandidates(sql, alice, projectTopId)
  await expect(loadCandidateThumbnail(sql, alice, 'not-a-uuid')).rejects.toBeInstanceOf(
    CandidateNotFoundError,
  )
  await expect(
    loadCandidateThumbnail(sql, alice, '00000000-0000-0000-0000-000000000000'),
  ).rejects.toBeInstanceOf(CandidateNotFoundError)
  await expect(loadCandidateThumbnail(sql, alice, candidates[1]!.id)).rejects.toBeInstanceOf(
    CandidateNotFoundError,
  )
})

test('queued thumbnail job keeps candidate rows behind progress', () => {
  expect(projectViewState({
    hasActiveJob: false,
    candidateCount: 10,
    thumbnailJobStatus: 'queued',
  })).toBe('progress')
})

test('terminal or legacy thumbnail state reveals results', () => {
  for (const thumbnailJobStatus of ['done', 'failed', 'dead', null] as const) {
    expect(projectViewState({
      hasActiveJob: false,
      candidateCount: 10,
      thumbnailJobStatus,
    })).toBe('results')
  }
})

test('angka dikembalikan sebagai number, bukan string', async () => {
  const [first] = await listCandidates(sql, alice, projectId)
  expect(typeof first!.score).toBe('number')
  expect(typeof first!.startSec).toBe('number')
  expect(typeof first!.endSec).toBe('number')
  expect(first!.score).toBeCloseTo(0.9)
})

test('hook, alasan, dan potongan transkrip diambil dari kolomnya masing-masing', async () => {
  const [first] = await listCandidates(sql, alice, projectId)
  expect(first!.title).toBe('Tinggi')
  expect(first!.hookText).toBe('hook Tinggi')
  expect(first!.reason).toBe('alasan Tinggi')
  expect(first!.transcriptSlice).toBe('transkrip Tinggi')
})

test('alasan yang kosong di database tetap null, bukan string', async () => {
  const rows = await listCandidates(sql, alice, projectId)
  const rendah = rows.find((r) => r.title === 'Rendah')
  expect(rendah!.reason).toBeNull()
  expect(rendah!.hookText).toBe('hook Rendah')
})

test('user lain tidak mendapat kandidat apa pun', async () => {
  expect(await listCandidates(sql, bob, projectId)).toEqual([])
})

test('proyek tidak dikenal menghasilkan daftar kosong, bukan error', async () => {
  const rows = await listCandidates(sql, alice, '00000000-0000-0000-0000-000000000000')
  expect(rows).toEqual([])
})

// /projects/<apa pun> cocok dengan rute dinamis, jadi id ngawur sampai ke sini.
test.each(['bukan-uuid', '', 'abc def', "'; drop table clip_candidates; --"])(
  'id proyek tidak berbentuk uuid (%j) menghasilkan daftar kosong, bukan error',
  async (bad) => {
    await expect(listCandidates(sql, alice, bad)).resolves.toEqual([])
  },
)

test.each([
  [0, 65, '0:00 – 1:05 (65 detik)'],
  [10, 80, '0:10 – 1:20 (70 detik)'],
  [3600, 3665, '60:00 – 61:05 (65 detik)'],
])('formatRange(%i, %i)', (start, end, expected) => {
  expect(formatRange(start, end)).toBe(expected)
})

// start_sec/end_sec bertipe numeric(10,3): rentang dan durasi harus konsisten.
test.each([
  [0, 65.6, '0:00 – 1:05 (65 detik)'],
  [10.4, 80.9, '0:10 – 1:20 (70 detik)'],
  [59.9, 120.1, '0:59 – 2:00 (61 detik)'],
])('formatRange(%f, %f) tetap konsisten untuk detik pecahan', (start, end, expected) => {
  expect(formatRange(start, end)).toBe(expected)
})

describe('projectViewState', () => {
  test.each(['queued','running','failed','dead'] as const)('shows %s pipeline recovery alongside existing candidates', pipelineJobStatus => {
    expect(projectViewState({hasActiveJob:false,candidateCount:3,pipelineJobStatus})).toBe('progress')
  })
  test('completed empty pipeline does not keep reloading the progress view', () => {
    expect(projectViewState({hasActiveJob:true,candidateCount:0,pipelineJobStatus:'done'})).toBe('no-job')
  })
  test('kandidat sudah ada: progress tidak ditampilkan lagi', () => {
    expect(projectViewState({ hasActiveJob: true, candidateCount: 3 })).toBe('results')
    expect(projectViewState({ hasActiveJob: false, candidateCount: 3 })).toBe('results')
  })

  test('belum ada kandidat tapi ada job: tampilkan progress', () => {
    expect(projectViewState({ hasActiveJob: true, candidateCount: 0 })).toBe('progress')
  })

  test('belum ada kandidat dan tanpa job: bukan progress', () => {
    expect(projectViewState({ hasActiveJob: false, candidateCount: 0 })).toBe('no-job')
  })
})

describe('CandidateList', () => {
  test('menampilkan hook, rentang, skor persen, dan kutipan transkrip', async () => {
    const rows = await listCandidates(sql, alice, projectId)
    const html = renderToStaticMarkup(createElement(CandidateList, { candidates: rows }))

    expect(html).toContain('hook Tinggi')
    expect(html).toContain('transkrip Tinggi')
    expect(html).toContain('0:10 – 1:20 (70 detik)')
    expect(html).toContain('skor 90')
    expect(html).not.toContain('skor 0.9')
    // Dua dari tiga kandidat punya alasan; yang null tidak boleh menyisakan
    // blok kosong di halaman.
    expect(html).toContain('<em>alasan Tinggi</em>')
    expect(html.match(/<em>/g)?.length).toBe(2)
  })

  test('daftar kosong tidak mengklaim analisis masih berjalan', () => {
    const html = renderToStaticMarkup(createElement(CandidateList, { candidates: [] }))
    expect(html).toContain('Belum ada kandidat klip.')
    expect(html).not.toContain('masih berjalan')
  })
})

describe('halaman proyek', () => {
  test('tanpa sesi hanya meminta login, tidak menyentuh data', async () => {
    infra.user = null
    const html = await renderPage(projectId)
    expect(html).toContain('Silakan masuk dulu.')
    expect(html).not.toContain('hook Tinggi')
  })

  test('ada kandidat: hasil ditampilkan tanpa bilah progress', async () => {
    infra.user = { id: alice }
    const html = await renderPage(projectId, 'job-123')
    expect(html).toContain('hook Tinggi')
    expect(html).not.toContain('Memuat status')
    expect(html).not.toContain('Belum ada analisis yang berjalan')
  })

  test('belum ada kandidat dengan job aktif: progress, bukan klaim tanpa job', async () => {
    infra.user = { id: alice }
    const html = await renderPage(projectKosongId, 'job-123')
    expect(html).toContain('Memuat status')
    expect(html).not.toContain('Belum ada analisis yang berjalan')
  })

  test('belum ada kandidat tanpa job aktif: kalimat jujur, bukan bilah progress', async () => {
    infra.user = { id: alice }
    const html = await renderPage(projectKosongId)
    expect(html).toContain('Belum ada analisis yang berjalan untuk proyek ini.')
    expect(html).not.toContain('Memuat status')
  })

  test('id proyek ngawur tetap merender halaman kosong, bukan melempar', async () => {
    infra.user = { id: alice }
    const html = await renderPage('bukan-uuid')
    expect(html).toContain('Belum ada kandidat klip.')
  })
})

describe('batas error halaman proyek', () => {
  test('menampilkan pesan Indonesia tanpa membocorkan detail driver', () => {
    const boom = new Error('invalid input syntax for type uuid: "bukan-uuid"')
    const html = renderToStaticMarkup(
      createElement(ProjectError, { error: boom, reset: () => {} }),
    )

    expect(html).toContain('Terjadi kesalahan di sistem kami')
    expect(html).not.toContain('uuid')
    expect(html).not.toContain('invalid input syntax')
  })
})
