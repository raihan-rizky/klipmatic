import { NextResponse } from 'next/server'
import { sql } from '@/lib/db'
import { currentAppUser } from '@/lib/auth/currentUser'
import { retryProjectJob, ProjectJobError } from '@/lib/projectJobs'

export async function POST(request:Request,{params}:{params:Promise<{id:string}>}) {
  const user=await currentAppUser()
  if (!user) return NextResponse.json({error:{code:'UNAUTHORIZED',message:'Silakan masuk dulu.'}},{status:401})
  const body=await request.json().catch(()=>null)
  if (!body || typeof body !== 'object' || Object.keys(body).length!==1 || typeof body.jobId!=='string'
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.jobId)) {
    return NextResponse.json({error:{code:'INVALID_REQUEST',message:'Pilih proses yang ingin dicoba ulang.'}},{status:400})
  }
  try {
    const {id}=await params
    const result=await retryProjectJob(sql,user.id,id,body.jobId)
    return NextResponse.json(result,{status:result.created?201:200})
  } catch (error) {
    const status=error instanceof ProjectJobError ? error.status : 500
    return NextResponse.json({error:{code:status===404?'NOT_FOUND':status===409?'CONFLICT':'INTERNAL',
      message:status===409?'Tahap proyek sudah berubah atau tidak dapat dicoba ulang.':'Permintaan tidak dapat diproses.'}},{status})
  }
}
