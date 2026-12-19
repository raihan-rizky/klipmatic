import { createHash } from 'node:crypto'
import type { Sql } from 'postgres'
import { normalizeSourceUrl } from '@klipmatic/shared'

export interface CreateProjectResult {
  projectId: string
  jobId: string
}

export class ClipSubmissionConflictError extends Error {
  readonly code = 'REQUEST_CONFLICT'

  constructor() {
    super('This request key was already used with a different URL.')
    this.name = 'ClipSubmissionConflictError'
  }
}

/**
 * Sumber selalu dibuat privat terlebih dahulu. Promosi menjadi publik hanya
 * dilakukan handler ingest setelah yt-dlp memastikan `availability == 'public'`.
 * Urutan ini mencegah video unlisted ikut masuk cache global.
 */
export async function createProjectFromUrl(
  sql: Sql,
  userId: string,
  rawUrl: string,
  requestKey?: string,
): Promise<CreateProjectResult> {
  const unkeyedSource = requestKey === undefined ? normalizeSourceUrl(rawUrl) : null

  return sql.begin(async (tx) => {
    if (requestKey !== undefined) {
      const payloadHash = createHash('sha256').update(JSON.stringify({ url: rawUrl })).digest('hex')
      // Competing inserts with the same key wait for the first transaction.
      await tx`
        insert into clip_submission_receipts (user_id, request_key, payload_hash)
        values (${userId}, ${requestKey}, ${payloadHash})
        on conflict (user_id, request_key) do nothing
      `
      const [receipt] = await tx<{
        payload_hash: string
        project_id: string | null
        job_id: string | null
      }[]>`
        select payload_hash, project_id, job_id
        from clip_submission_receipts
        where user_id = ${userId} and request_key = ${requestKey}
        for update
      `
      if (!receipt) throw new Error('Clip submission receipt is missing.')
      if (receipt.payload_hash !== payloadHash) throw new ClipSubmissionConflictError()
      if (receipt.project_id && receipt.job_id) {
        return { projectId: receipt.project_id, jobId: receipt.job_id }
      }
    }

    const norm = unkeyedSource ?? normalizeSourceUrl(rawUrl)
    const [source] = await tx`
      insert into sources (kind, external_id, is_public, owner_user_id, url_original, status)
      values (${norm.kind}, ${norm.externalId}, false, ${userId}, ${norm.urlOriginal}, 'pending')
      on conflict (kind, external_id, owner_user_id) where not is_public
      do update set updated_at = now()
      returning id
    `
    const sourceId = source!.id as string

    const [project] = await tx`
      insert into projects (user_id, source_id, title)
      values (${userId}, ${sourceId}, ${norm.urlOriginal})
      returning id
    `
    const projectId = project!.id as string

    // tx.json() menyerahkan serialisasi ke postgres.js. Meng-JSON.stringify
    // sendiri lalu meng-cast ::jsonb menghasilkan encoding ganda: yang
    // tersimpan adalah string scalar JSON, bukan objek, sehingga worker
    // Python menerima str dan payload["source_id"] gagal.
    const [job] = await tx`
      insert into jobs (type, payload, user_id, project_id)
      values ('ingest',
              ${tx.json({ source_id: sourceId, project_id: projectId })},
              ${userId}, ${projectId})
      returning id
    `
    const jobId = job!.id as string

    if (requestKey !== undefined) {
      await tx`
        update clip_submission_receipts
        set project_id = ${projectId}, job_id = ${jobId}
        where user_id = ${userId} and request_key = ${requestKey}
      `
    }
    return { projectId, jobId }
  }) as Promise<CreateProjectResult>
}
