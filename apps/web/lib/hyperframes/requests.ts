import { createHash } from 'node:crypto'
import type { TransactionSql } from 'postgres'
import { HyperframeError, requireId } from './errors'

function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value !== null && typeof value === 'object') return '{' + Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => JSON.stringify(key) + ':' + canonical(child)).join(',') + '}'
  return JSON.stringify(value)
}

export async function reserveRequest(tx: TransactionSql, userId: string, key: string, action: string, payload: unknown): Promise<{id: string; result: any}> {
  requireId(key)
  const hash = createHash('sha256').update(canonical(payload)).digest('hex')
  await tx`insert into hyperframe_requests (user_id, request_key, action, payload_hash) values (${userId}, ${key}, ${action}, ${hash}) on conflict (user_id, request_key) do nothing`
  const [row] = await tx`select id, action, payload_hash, result from hyperframe_requests where user_id = ${userId} and request_key = ${key} for update`
  if (row!.action !== action || row!.payload_hash !== hash) throw new HyperframeError('REQUEST_CONFLICT', 'This request key was already used for a different action. Refresh and try again.', 409)
  return { id: String(row!.id), result: row!.result }
}

export async function finishRequest(tx: TransactionSql, id: string, projectId: string, result: unknown): Promise<void> {
  await tx`update hyperframe_requests set project_id = ${projectId}, result = ${tx.json(JSON.parse(JSON.stringify(result)))} where id = ${id}`
}
