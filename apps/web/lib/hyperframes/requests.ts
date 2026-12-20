import { createHash } from 'node:crypto'
import type { Sql, TransactionSql } from 'postgres'
import { HyperframeError, requireId } from './errors'
import type { SubmittedRevision } from './types'

export async function submissionReceipt(sql: Sql, userId: string, projectId: string, key: string): Promise<SubmittedRevision | null> {
  requireId(projectId)
  requireId(key)
  const [row] = await sql`select r.result from hyperframe_requests r join projects p on p.id = r.project_id
    where r.user_id = ${userId} and p.user_id = ${userId} and r.project_id = ${projectId} and r.request_key = ${key}
    and r.action in ('generate', 'retry-generation', 'retry-render')`
  return row?.result ? {
    revisionId: row.result.revisionId, jobId: row.result.jobId,
    ...(row.result.layered ? { layered: true } : {}),
  } : null
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value !== null && typeof value === 'object') return '{' + Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => JSON.stringify(key) + ':' + canonical(child)).join(',') + '}'
  return JSON.stringify(value)
}

export async function reserveRequest(tx: TransactionSql, userId: string, key: string, action: string, payload: unknown, fundingId?: unknown): Promise<{id: string; result: any}> {
  requireId(key)
  if (fundingId !== undefined) {
    requireId(fundingId)
    await tx`select set_config('klipmatic.video_key',${fundingId},true)`
  }
  const hash = createHash('sha256').update(canonical(fundingId ? { payload, fundingId } : payload)).digest('hex')
  await tx`insert into hyperframe_requests (user_id, request_key, action, payload_hash) values (${userId}, ${key}, ${action}, ${hash}) on conflict (user_id, request_key) do nothing`
  const [row] = await tx`select id, action, payload_hash, result from hyperframe_requests where user_id = ${userId} and request_key = ${key} for update`
  if (row!.action !== action || row!.payload_hash !== hash) throw new HyperframeError('REQUEST_CONFLICT', 'This request key was already used for a different action. Refresh and try again.', 409)
  return { id: String(row!.id), result: row!.result }
}

export async function finishRequest(tx: TransactionSql, id: string, projectId: string, result: unknown): Promise<void> {
  await tx`update hyperframe_requests set project_id = ${projectId}, result = ${tx.json(JSON.parse(JSON.stringify(result)))} where id = ${id}`
}
