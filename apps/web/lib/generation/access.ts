import { createHash } from 'node:crypto'
import { isIP } from 'node:net'
import type { Sql } from 'postgres'
import { HyperframeError } from '../hyperframes/errors'
import type { Tier } from './policy'

export const privateHeaders = { 'Cache-Control': 'private, no-store' }

export function sameOrigin(request: Request) {
  const url = new URL(request.url)
  const origin = process.env.HYPERFRAMES_APP_ORIGIN || url.protocol + '//' + (request.headers.get('host') ?? url.host)
  return request.headers.get('origin') === new URL(origin).origin
}

export async function tierFor(sql: Sql, guest: boolean): Promise<Tier> {
  const [row] = await sql`select settings->(${guest ? 'guest' : 'registered'}::text) as tier from generation_policy`
  return row!.tier
}

export async function clipAllowed(sql: Sql, guest: boolean, action: 'manual' | 'preview' | 'generate') {
  const tier = await tierFor(sql, guest)
  return tier.access && tier[action] && (action !== 'generate' || tier.manual)
}

export async function networkAdmission(sql: Sql, request: Request, action: 'signupBurst' | 'networkBurst') {
  const address = request.headers.get('x-klipmatic-client') ?? ''
  const network = isIP(address) ? address : 'local'
  const bucket = createHash('sha256').update(action + ':' + network).digest('hex')
  const [row] = await sql`with cleanup as (
      delete from generation_bursts where bucket in (
        select bucket from generation_bursts where expires < now()-interval '1 minute' limit 32 for update skip locked
      ) and bucket<>${bucket}
    ), usage as (
      insert into generation_bursts(bucket,expires,hits) values(${bucket},now()+interval '1 minute',1)
      on conflict(bucket) do update set
        hits=case when generation_bursts.expires<=now() then 1 else generation_bursts.hits+1 end,
        expires=case when generation_bursts.expires<=now() then excluded.expires else generation_bursts.expires end
      returning hits
    ) select hits <= (settings->>${action})::int as allowed from generation_policy,usage`
  return !!row?.allowed
}

export async function editorAccess(sql: Sql, request: Request, path: string[], guest: boolean) {
  const tier = await tierFor(sql, guest)
  const action = path.at(-1)
  const read = ['GET', 'HEAD'].includes(request.method)
  let allowed = tier.access
  if (read) {
    if (!path.length || (path[1] === 'exports' && path.length === 2)) allowed = tier.history
    if (action === 'download') allowed = tier.download
    if (action === 'video' || action === 'poster' || action === 'preview') allowed = tier.preview
    if (path[1] === 'exports' && action === 'browser') allowed = tier.export
    if (path.length === 3 && path[1] === 'requests') allowed = true
  } else if (action === 'timeline' || action === 'fork' || action === 'assets' || action === 'apply-prompt-result' || action === 'promote-candidate' ||
      (request.method === 'PATCH' && action === 'layers')) {
    allowed &&= tier.manual
  } else if (path[1] === 'exports' || ['render','retry-render','browser-export'].includes(action ?? '')) {
    allowed = action === 'cancel' || (allowed && tier.export)
  } else if (action === 'layers') {
    allowed &&= tier.manual || tier.generate
  } else if (request.method === 'POST' && (path.length === 0 || path[1] === 'revisions')) {
    if (!await networkAdmission(sql, request, 'networkBurst')) {
      throw new HyperframeError('BURST_LIMIT', 'Too many requests. Try again in a minute.', 429)
    }
  }
  if (!allowed) throw new HyperframeError('ACTION_PAUSED', 'This action is paused for your account.', 403)
}

const messages: Record<string, string> = {
  KEY_EXPIRED: 'Select your API key again to continue.',
  KEY_REQUIRED: 'Confirm a personal API key to edit this video.',
  VIDEO_PENDING: 'The first video is still processing. Wait for it to finish before editing.',
  ALREADY_GENERATED: 'This video is ready. Reopen it to see the result.',
  ACTION_PAUSED: 'Generation is paused. Your draft is saved.',
  INPUT_LIMIT: 'Check the current limits for duration, prompt length and reference images.',
  POOL_FULL: 'The monthly pool is full. Your draft is saved.',
  POOL_PENDING: 'The remaining places are in use. Refresh after the current videos finish.',
  PERSONAL_LIMIT: 'You have used your monthly video allowance.',
  EDIT_LIMIT: 'You have used the prompt edits available for this video.',
  TOKEN_LIMIT: 'This video has used its editing token allowance.',
  BURST_LIMIT: 'Too many attempts. Try again in a minute.',
  STORAGE_LIMIT: 'Storage is full. Free some space before uploading.',
}

export function policyFailure(error: unknown) {
  if (error instanceof Error && 'code' in error && error.code === 'P0001' && Object.hasOwn(messages, error.message)) {
    return new HyperframeError(error.message, messages[error.message]!, 409)
  }
}
