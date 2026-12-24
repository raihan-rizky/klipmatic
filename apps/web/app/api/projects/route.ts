import { NextResponse } from 'next/server'
import { UnsupportedUrlError } from '@klipmatic/shared'
import { ClipSubmissionConflictError, createProjectFromUrl } from '@/lib/createProject'
import { sql } from '@/lib/db'
import { messageFor } from '@/lib/errorMessages'
import { errorFields, withRequestLogging } from '@/lib/observability'
import { currentAppUser } from '@/lib/auth/currentUser'
import { tierFor } from '@/lib/generation/access'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const POST = withRequestLogging('/api/projects', async (req, _ctx, log) => {
  const user = await currentAppUser()
  if (!user) return NextResponse.json({ error: { code: 'UNAUTHORIZED', message: 'Silakan masuk dulu.' } }, { status: 401 })

  let url: unknown
  let requestKey: unknown
  try {
    ;({ url, requestKey } = await req.json())
  } catch {
    url = null
  }
  if (typeof url !== 'string' || !url.trim()) {
    return NextResponse.json(
      { error: { code: 'SOURCE_UNSUPPORTED', message: messageFor('SOURCE_UNSUPPORTED') } },
      { status: 400 },
    )
  }
  if (requestKey !== undefined && (typeof requestKey !== 'string' || !UUID.test(requestKey))) {
    return NextResponse.json(
      { error: { code: 'INVALID_REQUEST', message: 'Kunci pengiriman tidak valid.' } },
      { status: 400 },
    )
  }

  try {
    if (user.guest && !(await tierFor(sql, true)).access) {
      return NextResponse.json({ error: { code: 'ACTION_PAUSED', message: 'Akses klip untuk tamu sedang dijeda.' } }, { status: 403 })
    }
    // Auth tetap berasal dari Supabase, sedangkan data aplikasi berada di
    // PostgreSQL lokal. Pastikan user Auth memiliki profil lokal sebelum
    // membuat source/project yang memiliki foreign key ke profiles.user_id.
    await sql`
      insert into profiles (user_id)
      values (${user.id})
      on conflict (user_id) do nothing
    `
    const result = await createProjectFromUrl(sql, user.id, url, requestKey)
    log.info('project.submitted', {
      project_id: result.projectId,
      job_id: result.jobId,
    })
    return NextResponse.json(result, { status: 201 })
  } catch (e) {
    if (e instanceof ClipSubmissionConflictError) {
      return NextResponse.json(
        { error: { code: e.code, message: 'Kunci pengiriman ini sudah dipakai untuk link lain. Mulai analisis baru.' } },
        { status: 409 },
      )
    }
    if (e instanceof UnsupportedUrlError) {
      return NextResponse.json(
        { error: { code: e.code, message: messageFor(e.code) } },
        { status: 400 },
      )
    }
    log.error('project.create.failed', errorFields(e))
    return NextResponse.json(
      { error: { code: 'INTERNAL', message: messageFor('INTERNAL') } },
      { status: 500 },
    )
  }
})
