import { beforeEach, expect, test, vi } from 'vitest'
const deps = vi.hoisted(() => ({
  user: {id:'user-1'} as {id:string; guest?:boolean}|null, get:vi.fn(), retry:vi.fn(), tier:vi.fn(),
}))
vi.mock('@/lib/auth/currentUser', () => ({currentAppUser:async()=>deps.user}))
vi.mock('@/lib/db', () => ({sql:{}}))
vi.mock('@/lib/generation/access', () => ({tierFor:deps.tier}))
vi.mock('@/lib/projectJobs', async importOriginal => ({
  ...await importOriginal<typeof import('../lib/projectJobs')>(),
  getProjectJob:deps.get, retryProjectJob:deps.retry,
}))
import { GET } from '../app/api/projects/[id]/job/route'
import { POST } from '../app/api/projects/[id]/retry/route'
import { ProjectJobError } from '../lib/projectJobs'
const id='00000000-0000-4000-8000-000000000001'
const jid='00000000-0000-4000-8000-000000000002'
const params={params:Promise.resolve({id})}
const request=(body:unknown)=>new Request(`http://localhost/api/projects/${id}/retry`,
  {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
beforeEach(()=>{
  deps.user={id:'user-1'}
  deps.get.mockReset().mockResolvedValue(null)
  deps.retry.mockReset().mockResolvedValue({jobId:jid,created:true})
  deps.tier.mockReset()
})
test('both routes require authentication before accessing jobs',async()=>{
  deps.user=null
  expect((await GET(new Request('http://localhost'),params)).status).toBe(401)
  expect((await POST(request({jobId:jid}),params)).status).toBe(401)
  expect(deps.get).not.toHaveBeenCalled()
  expect(deps.retry).not.toHaveBeenCalled()
})
test('status response includes server UTC time',async()=>{
  const body=await (await GET(new Request('http://localhost'),params)).json()
  expect(body.job).toBeNull()
  expect(Math.abs(Date.parse(body.server_time)-Date.now())).toBeLessThan(1000)
})
test('retry returns 201 for a new job and 200 for an existing replacement',async()=>{
  expect((await POST(request({jobId:jid}),params)).status).toBe(201)
  deps.retry.mockResolvedValue({jobId:jid,created:false})
  expect((await POST(request({jobId:jid}),params)).status).toBe(200)
  expect(deps.retry).toHaveBeenCalledWith({},'user-1',id,jid)
})
test.each([true,false])('checks guest access before retrying a project (%s)',async access=>{
  deps.user={id:'guest-1',guest:true}
  deps.tier.mockResolvedValue({access})
  const response=await POST(request({jobId:jid}),params)
  expect(response.status).toBe(access?201:403)
  expect(deps.tier).toHaveBeenCalledWith({},true)
  if (access) expect(deps.retry).toHaveBeenCalledWith({},'guest-1',id,jid)
  else expect(deps.retry).not.toHaveBeenCalled()
})
test.each([{}, {jobId:'invalid'}, {jobId:jid,payload:{type:'analyze'}}, {jobId:jid,userId:'other'}])(
  'rejects malformed or client-supplied job fields %j',async body=>{
    expect((await POST(request(body),params)).status).toBe(400)
    expect(deps.retry).not.toHaveBeenCalled()
  })
test.each([404,409])('returns safe %i errors without internal details',async status=>{
  deps.retry.mockRejectedValue(new ProjectJobError(status))
  expect((await POST(request({jobId:jid}),params)).status).toBe(status)
})
test('unexpected database errors never serialize diagnostic text',async()=>{
  deps.get.mockRejectedValue(new Error('cookie=secret https://signed.test/private'))
  const response=await GET(new Request('http://localhost'),params)
  expect(response.status).toBe(500)
  expect(await response.text()).not.toMatch(/cookie|signed.test|secret/)
})
