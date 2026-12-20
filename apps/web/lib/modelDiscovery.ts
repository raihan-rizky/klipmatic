import { lookup } from 'node:dns/promises'
import { request } from 'node:https'
import { BlockList, isIP } from 'node:net'
import type { Provider } from './apiKeyConfig'
import { HyperframeError } from './hyperframes/errors'

const denied = new BlockList()
for (const cidr of ['0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8','169.254.0.0/16','172.16.0.0/12','192.0.0.0/24','192.0.2.0/24','192.88.99.0/24','192.168.0.0/16','198.18.0.0/15','198.51.100.0/24','203.0.113.0/24','224.0.0.0/4','240.0.0.0/4']) {
  const [ip, prefix] = cidr.split('/')
  denied.addSubnet(ip!, Number(prefix), 'ipv4')
}
for (const [ip, prefix] of [['2001::',23],['2001:db8::',32],['2002::',16],['3fff::',20]] as const) denied.addSubnet(ip, prefix, 'ipv6')

export function publicAddress(ip: string) {
  if (isIP(ip) === 4) return !denied.check(ip, 'ipv4')
  return isIP(ip) === 6 && /^[23]/i.test(ip) && !denied.check(ip, 'ipv6')
}

export function providerRoot(provider: Provider, base?: string | null) {
  if (provider === 'gemini') return 'https://generativelanguage.googleapis.com/v1beta'
  let url: URL
  try { url = new URL(base || (provider === 'anthropic_compat' ? 'https://api.anthropic.com' : '')) }
  catch { throw new HyperframeError('ENDPOINT_INVALID', 'Enter a public HTTPS API endpoint.') }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new HyperframeError('ENDPOINT_INVALID', 'Enter a public HTTPS API endpoint.')
  let root = url.href.replace(/\/+$/, '')
  if (provider === 'anthropic_compat' && !root.endsWith('/v1')) root += '/v1'
  return root
}

export function modelPage(provider: Provider, body: any) {
  const items = provider === 'gemini' ? body?.models : body?.data
  if (!Array.isArray(items)) throw new HyperframeError('NO_LIST', 'Model listing is unavailable. Enter the exact model ID.')
  const seen = new Set<string>()
  const models: { id: string; label: string; compatibility: string }[] = []
  for (const item of items) {
    const id = provider === 'gemini' && typeof item?.name === 'string' ? item.name.replace(/^models\//, '') : item?.id
    if (typeof id !== 'string' || !id || id.length > 256 || seen.has(id)) continue
    const methods = item.supportedGenerationMethods
    if (Array.isArray(methods) && !methods.some(m => ['generateContent','streamGenerateContent'].includes(m))) continue
    const outputs = item.architecture?.output_modalities
    if (Array.isArray(outputs) && !outputs.includes('text')) continue
    seen.add(id)
    models.push({ id, label: String(item.displayName || item.display_name || item.name || id).slice(0,256), compatibility: 'unverified' })
  }
  const next = body.nextPageToken || (body.has_more && (body.last_id || models.at(-1)?.id))
  return { models, nextCursor: typeof next === 'string' && next.length <= 2048 ? next : null }
}

let active = 0
export async function fetchModels(provider: Provider, root: string, secret: string, cursor?: string) {
  if (active >= 8) throw new HyperframeError('LIST_BUSY','Model discovery is busy. Try again shortly.',429)
  active++
  const signal = AbortSignal.timeout(10000)
  try {
    const url = new URL(root + '/models')
    if (provider === 'gemini') url.searchParams.set('pageSize','100')
    if (provider === 'anthropic_compat') url.searchParams.set('limit','100')
    if (cursor) url.searchParams.set(provider === 'gemini' ? 'pageToken' : provider === 'anthropic_compat' ? 'after_id' : 'after',cursor)
    const host = url.hostname.replace(/^\[|\]$/g,'')
    const addresses = await Promise.race([lookup(host,{all:true}),new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(new Error('timeout')), {once:true}))])
    if (!addresses.length || addresses.some(a => !publicAddress(a.address))) throw new HyperframeError('ENDPOINT_INVALID','The endpoint must resolve to a public address.')
    const headers: Record<string,string> = { Host: url.host, Accept: 'application/json' }
    if (provider === 'gemini') headers['x-goog-api-key'] = secret
    else if (provider === 'anthropic_compat') { headers['x-api-key'] = secret; headers['anthropic-version'] = '2023-06-01' }
    else headers.Authorization = 'Bearer ' + secret
    const data = await new Promise<unknown>((resolve,reject) => {
      const req = request({hostname:addresses[0]!.address, port:url.port || 443, servername:host, path:url.pathname+url.search, headers, signal, agent:false}, res => {
        const code = res.statusCode ?? 500
        if (code !== 200) {
          res.destroy()
          reject(new HyperframeError('MODEL_LIST_FAILED', code === 401 ? 'Check your API key.' : code === 429 ? 'Provider rate limit reached. Try again later.' : 'This provider could not list models. Enter the exact model ID.', code === 429 ? 429 : 400))
          return
        }
        let size = 0
        const parts: Buffer[] = []
        res.on('error',reject)
        res.on('data', (part: Buffer) => {
          size += part.length
          if (size > 2 * 1024 * 1024) res.destroy(new Error('list too large'))
          else parts.push(part)
        })
        res.on('end', () => { try { resolve(JSON.parse(Buffer.concat(parts).toString())) } catch { reject(new Error('invalid response')) } })
      })
      req.on('error',reject)
      req.end()
    })
    return modelPage(provider,data)
  } catch (error) {
    if (error instanceof HyperframeError) throw error
    throw new HyperframeError('LIST_UNAVAILABLE','Could not fetch models. Retry or enter the exact model ID.',502)
  } finally { active-- }
}
