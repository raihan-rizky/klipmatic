import { randomBytes } from 'node:crypto'
import type { Sql } from 'postgres'
import { mintPreviewCapability, requireSeparatePreviewOrigin } from '../../../../packages/hyperframes/src/previewCapability'
import { HyperframeError, notFound, requireId } from './errors'

export async function createSourcePreview(sql: Sql, userId: string, projectId: string, revisionId: string) {
  requireId(projectId); requireId(revisionId)
  const [revision] = await sql`select r.source_status, r.source_hash from hyperframe_revisions r join projects p on p.id = r.project_id where r.id = ${revisionId} and p.id = ${projectId} and p.user_id = ${userId}`
  if (!revision) notFound()
  if (revision.source_status !== 'ready') throw new HyperframeError('SOURCE_NOT_READY', 'Animasi masih diperiksa.', 409)
  const origin = process.env.HYPERFRAMES_PREVIEW_ORIGIN
  const parentOrigin = process.env.HYPERFRAMES_APP_ORIGIN
  const secret = process.env.HYPERFRAMES_PREVIEW_SECRET
  if (!origin || !parentOrigin || !secret) return null
  requireSeparatePreviewOrigin(origin, parentOrigin)
  const nonce = randomBytes(16).toString('hex')
  const now = Date.now()
  const token = mintPreviewCapability({ projectId, revisionId, sourceHash: String(revision.source_hash), parentOrigin, nonce }, secret, now)
  return { url: `${origin}/preview/${token}/_player.html`, nonce, expires: now + 300000 }
}
