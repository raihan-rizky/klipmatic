import { NextResponse } from 'next/server'
import { sql } from '@/lib/db'
import { currentAppUser } from '@/lib/auth/currentUser'
import { tierFor } from '@/lib/generation/access'
import { retryProjectJob, ProjectJobError } from '@/lib/projectJobs'
import { isWorkerRetryReason } from '@/lib/workerJobs'
import { writeEvent } from '@/lib/observability'

export async function POST(request:Request,{params}:{params:Promise<{id:string}>}) {
  const user=await currentAppUser()
  if (!user) return NextResponse.json({error:{code:'UNAUTHORIZED',message:'Silakan masuk dulu.'}},{status:401})
  const body=await request.json().catch(()=>null)
  if (!body || typeof body !== 'object' || Object.keys(body).some(key => key !== 'jobId' && key !== 'reason')
      || (body.reason !== undefined && !isWorkerRetryReason(body.reason)) || typeof body.jobId!=='string'
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.jobId)) {
    return NextResponse.json({error:{code:'INVALID_REQUEST',message:'Pilih proses yang ingin dicoba ulang.'}},{status:400})
  }
  const {id}=await params
  try {
    if (user.guest && !(await tierFor(sql,true)).access) {
      return NextResponse.json({error:{code:'ACTION_PAUSED',message:'Akses klip untuk tamu sedang dijeda.'}},{status:403})
    }
    const result=body.reason ? await retryProjectJob(sql,user.id,id,body.jobId,body.reason) : await retryProjectJob(sql,user.id,id,body.jobId)
    writeEvent('INFO', result.created ? 'job.retry_accepted' : 'job.retry_reused',
      {project_id:id, job_id:body.jobId, replacement_id:result.jobId, reason:body.reason})
    return NextResponse.json(result,{status:result.created?201:200})
  } catch (error) {
    const status=error instanceof ProjectJobError ? error.status : 500
    writeEvent('WARNING', 'job.retry_rejected', {project_id:id, job_id:body.jobId, status_code:status, reason:body.reason})
    return NextResponse.json({error:{code:status===404?'NOT_FOUND':status===409?'CONFLICT':'INTERNAL',
      message:status===409?'Tahap proyek sudah berubah atau tidak dapat dicoba ulang.':'Permintaan tidak dapat diproses.'}},{status})
  }
}
