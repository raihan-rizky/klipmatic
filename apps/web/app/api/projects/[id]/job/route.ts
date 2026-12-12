import { NextResponse } from 'next/server'
import { sql } from '@/lib/db'
import { currentAppUser } from '@/lib/auth/currentUser'
import { getProjectJob, ProjectJobError } from '@/lib/projectJobs'

export async function GET(_request:Request,{params}:{params:Promise<{id:string}>}) {
  const user=await currentAppUser()
  if (!user) return NextResponse.json({error:{code:'UNAUTHORIZED',message:'Silakan masuk dulu.'}},{status:401})
  try {
    const {id}=await params
    return NextResponse.json({job:await getProjectJob(sql,user.id,id),server_time:new Date().toISOString()},
      {headers:{'Cache-Control':'no-store'}})
  } catch (error) {
    const status=error instanceof ProjectJobError ? error.status : 500
    return NextResponse.json({error:{code:status===404?'NOT_FOUND':'INTERNAL',message:'Status proses tidak tersedia.'}},{status})
  }
}
