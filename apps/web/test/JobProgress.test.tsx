// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
const deps=vi.hoisted(()=>({refresh:vi.fn()}))
vi.mock('next/navigation',()=>({useRouter:()=>({refresh:deps.refresh})}))
import { JobProgress } from '../components/JobProgress'

const base={id:'job-1',type:'ingest',status:'dead',progress:0,error_code:'SOURCE_BLOCKED',
  attempts:3,max_attempts:3,run_after:null,phase:'failed',reason:'SOURCE_HTTP',can_retry:true}
let fetcher: ReturnType<typeof vi.fn>
beforeEach(()=>{
  vi.useFakeTimers()
  deps.refresh.mockReset()
  fetcher=vi.fn(async()=>Response.json({job:base,server_time:'2026-12-12T12:00:00Z'}))
  vi.stubGlobal('fetch',fetcher)
})
afterEach(()=>{cleanup();vi.useRealTimers();vi.unstubAllGlobals()})
async function mount(){await act(async()=>{render(<JobProgress projectId="project-1" />)})}
test('a permanent source refusal directs the owner to import an original', async () => {
  const job = { ...base, status: 'failed', attempts: 1, reason: 'SOURCE_RESTRICTED', can_retry: false }
  fetcher.mockResolvedValue(Response.json({ job, server_time: '2026-12-12T12:00:00Z' }))
  await mount()
  expect(screen.getByRole('status')).toHaveTextContent(/file asli.*Google Drive/)
  expect(screen.getByRole('link', { name: 'Video baru' })).toHaveAttribute('href', '/')
  expect(screen.queryByRole('button', { name: 'Coba lagi' })).toBeNull()
})

test.each(['ingest','prepare_thumbnails','render_previews'])('terminal %s stops polling and offers explicit retry',async type=>{
  fetcher.mockResolvedValue(Response.json({job:{...base,type},server_time:'2026-12-12T12:00:00Z'}))
  await mount()
  expect(screen.getByText('Proses terhenti')).toBeInTheDocument()
  expect(screen.queryByText('Pipeline aktif')).toBeNull()
  expect(screen.getByRole('button',{name:'Coba lagi'})).toBeEnabled()
  await act(async()=>{vi.advanceTimersByTime(12000)})
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(deps.refresh).not.toHaveBeenCalled()
})
test('server time corrects a client clock that is years ahead',async()=>{
  vi.setSystemTime(new Date('2036-12-12T12:00:00Z'))
  fetcher.mockImplementation(async()=>Response.json({job:{...base,status:'queued',attempts:1,
    run_after:'2026-12-12T12:01:00Z',phase:'retry_wait',can_retry:false},server_time:'2026-12-12T12:00:00Z'}))
  await mount()
  expect(screen.getByRole('status')).toHaveTextContent('Mencoba ulang (2/3)')
  expect(screen.getByRole('status')).toHaveTextContent('60 detik')
})
test('retry is disabled while POST is pending and starts watching the replacement',async()=>{
  let finish!: (r:Response)=>void
  let next=false
  fetcher.mockImplementation(async (_url:string,init?:RequestInit)=>{
    if(init?.method==='POST')return new Promise<Response>(resolve=>{finish=resolve})
    return Response.json({job:next?{...base,id:'job-2',status:'running',attempts:1,phase:'preparing',can_retry:false}:base,
      server_time:'2026-12-12T12:00:00Z'})
  })
  await mount()
  const button=screen.getByRole('button',{name:'Coba lagi'})
  fireEvent.click(button)
  fireEvent.click(button)
  expect(button).toBeDisabled()
  expect(fetcher.mock.calls.filter(([,init])=>init?.method==='POST')).toHaveLength(1)
  next=true
  await act(async()=>{finish(Response.json({jobId:'job-2',created:true},{status:201}))})
  expect(screen.getByRole('status')).toHaveTextContent('Menyiapkan video')
})
test('completed previews refresh results once and stop polling',async()=>{
  fetcher.mockImplementation(async()=>Response.json({job:{...base,type:'render_previews',status:'done',can_retry:false},
    server_time:'2026-12-12T12:00:00Z'}))
  await mount()
  await act(async()=>{vi.advanceTimersByTime(12000)})
  expect(deps.refresh).toHaveBeenCalledTimes(1)
  expect(fetcher).toHaveBeenCalledTimes(1)
})

test('refreshes candidate results when analysis hands off to previews', async () => {
  let job = { ...base, id: 'analysis', type: 'analyze', status: 'running' }
  fetcher.mockImplementation(async () => Response.json({ job, server_time: '2026-12-12T12:00:00Z' }))
  await mount()
  expect(deps.refresh).not.toHaveBeenCalled()

  job = { ...job, id: 'thumbnails', type: 'prepare_thumbnails', status: 'queued' }
  await act(async () => { vi.advanceTimersByTime(3000) })
  expect(deps.refresh).toHaveBeenCalledTimes(1)
  await act(async () => { vi.advanceTimersByTime(3000) })
  expect(deps.refresh).toHaveBeenCalledTimes(1)
})
test('configuration failures provide settings instead of retry',async()=>{
  fetcher.mockImplementation(async()=>Response.json({job:{...base,error_code:'BYOK_INVALID',can_retry:false},
    server_time:'2026-12-12T12:00:00Z'}))
  await mount()
  expect(screen.queryByRole('button',{name:'Coba lagi'})).toBeNull()
  expect(screen.getByRole('link',{name:/Pengaturan/})).toHaveAttribute('href','/settings/keys')
})

test('an overdue queued stage offers a retry and reports available worker slots', async () => {
  fetcher.mockImplementation(async (_url: string, init?: RequestInit) => init?.method === 'POST'
    ? Response.json({ jobId: 'job-2', created: true }, { status: 201 })
    : Response.json({
        job: { ...base, status: 'queued', attempts: 0, timeout: 'queue_wait', availability: {
          state: 'available', available: 2, observedAt: '2026-12-12T12:00:00Z',
        } },
        server_time: '2026-12-12T12:00:00Z',
      }))
  await mount()
  expect(screen.getByRole('status')).toHaveTextContent('Waktu tunggu antrean habis.')
  expect(screen.getByText('2 slot worker tersedia')).toBeVisible()
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Coba lagi' })))
  expect(fetcher).toHaveBeenCalledWith('/api/projects/project-1/retry', expect.objectContaining({
    body: JSON.stringify({ jobId: 'job-1', reason: 'queue_wait' }),
  }))
})
