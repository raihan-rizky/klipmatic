import { createHmac, timingSafeEqual } from 'node:crypto'

export interface PreviewScope { projectId: string; revisionId: string; sourceHash: string; parentOrigin: string; nonce: string }
export interface PreviewCapability extends PreviewScope { expires: number }
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i

export function requireSeparatePreviewOrigin(preview: string, app: string): string {
  const target = new URL(preview)
  const parent = new URL(app)
  const allowed = (url: URL) => url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  if (!allowed(target) || !allowed(parent) || target.origin !== preview || parent.origin !== app || target.hostname === parent.hostname || target.username || target.password) throw new Error('Use a dedicated preview origin with a separate hostname.')
  return target.origin
}

function sign(body: string, secret: string): Buffer {
  if (secret.length < 32) throw new Error('The preview signing key must contain at least 32 characters.')
  return createHmac('sha256', secret).update(body).digest()
}

export function mintPreviewCapability(scope: PreviewScope, secret: string, now = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ ...scope, expires: now + 300000 })).toString('base64url')
  return body + '.' + sign(body, secret).toString('base64url')
}

export function verifyPreviewCapability(token: string, secret: string, now = Date.now()): PreviewCapability {
  if (token.length > 1400 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(token)) throw new Error('Preview access is invalid.')
  const [body, signature] = token.split('.')
  const expected = sign(body!, secret)
  const actual = Buffer.from(signature!, 'base64url')
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new Error('Preview access is invalid.')
  const value = JSON.parse(Buffer.from(body!, 'base64url').toString('utf8')) as PreviewCapability
  if (!uuid.test(value.projectId) || !uuid.test(value.revisionId) || !/^[a-f0-9]{64}$/.test(value.sourceHash) || !/^[a-f0-9]{32}$/.test(value.nonce) || !Number.isSafeInteger(value.expires) || value.expires <= now || value.expires > now + 330000 || new URL(value.parentOrigin).origin !== value.parentOrigin) throw new Error('Preview access is expired or invalid.')
  return value
}
