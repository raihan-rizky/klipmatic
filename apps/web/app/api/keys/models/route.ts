import { randomUUID } from 'node:crypto'
import { writeFile, unlink, statfs } from 'node:fs/promises'
import { NextResponse } from 'next/server'
import { openApiKey, sealApiKey } from '@klipmatic/db'
import { currentAppUser } from '@/lib/auth/currentUser'
import { sql } from '@/lib/db'
import { networkAdmission, privateHeaders, sameOrigin } from '@/lib/generation/access'
import { requestBody } from '@/lib/hyperframes/routes'
import { HyperframeError, requireId } from '@/lib/hyperframes/errors'
import { PROVIDERS } from '@/lib/apiKeyConfig'
import { fetchModels, providerRoot } from '@/lib/modelDiscovery'

const handoff = '/run/klipmatic-video-keys'
export async function POST(req: Request) {
  const reply = (data: unknown, status = 200) => NextResponse.json(data,{status,headers:privateHeaders})
  try {
    if (!sameOrigin(req)) throw new HyperframeError('ORIGIN_DENIED','Open the editor to use this action.',403)
    const user = await currentAppUser()
    if (!user) throw new HyperframeError('UNAUTHORIZED','Open the editor to start a session.',401)
    if (!user.operator && !await networkAdmission(sql,req,'networkBurst')) throw new HyperframeError('BURST_LIMIT','Try again in a minute.',429)
    const input = await requestBody(req)
    if (input.owner && input.owner !== user.id) throw new HyperframeError('SESSION_CHANGED','Your session changed. Reopen the key picker.',409)
    let { provider, baseUrl, secret } = input
    let version: string | null = null
    if (input.keyId) {
      requireId(input.keyId)
      const [key] = await sql`select provider,base_url,encrypted_key,key_tag,key_iv from api_keys where id=${input.keyId} and user_id=${user.id}`
      if (!key || user.guest) throw new HyperframeError('KEY_MISSING','Choose an available key.',404)
      provider = key.provider
      baseUrl = key.base_url
      version = key.key_iv
      if (input.action !== 'authorize') secret = openApiKey({encryptedKey:key.encrypted_key,keyTag:key.key_tag,keyIv:key.key_iv},process.env.BYOK_MASTER_KEY ?? '')
    }
    if (!PROVIDERS.includes(provider) || (baseUrl && typeof baseUrl !== 'string')) throw new HyperframeError('INVALID_PROVIDER','Choose a provider.')
    const endpoint = providerRoot(provider,baseUrl)
    if (!input.keyId || input.action !== 'authorize') {
      if (typeof secret !== 'string' || !secret.trim() || secret.length > 8192 || /[\r\n]/.test(secret)) throw new HyperframeError('KEY_INVALID','Enter a valid API key.')
    }
    const [row] = await sql`select settings from generation_policy`
    const settings = row!.settings
    if (!user.operator && (!settings[provider] || !settings[user.guest ? 'guest':'registered'].personalKeys)) throw new HyperframeError('ACTION_PAUSED','Personal keys are paused for this provider.',403)
    if (input.action !== 'authorize') {
      if (input.cursor && (typeof input.cursor !== 'string' || input.cursor.length > 2048)) throw new HyperframeError('INVALID_CURSOR','Refresh the list.')
      return reply(await fetchModels(provider,endpoint,secret,input.cursor))
    }
    const entered = typeof input.model === 'string' ? input.model.trim() : ''
    const model = provider === 'gemini' ? entered.replace(/^models\//,'') : entered
    if (!model || model.length > 256 || /[\x00-\x1f]/.test(model) || (provider === 'gemini' && !/^[\w.-]+$/.test(model))) throw new HyperframeError('MODEL_INVALID','Enter an exact model ID.')
    const id = randomUUID()
    let staged = false
    try {
      if (!input.keyId) {
        if ((await statfs(handoff)).type !== 0x01021994) throw new Error('Missing volatile volume')
        const sealed = sealApiKey(secret,process.env.BYOK_MASTER_KEY ?? '')
        await writeFile(handoff+'/'+id,JSON.stringify(sealed),{mode:0o640,flag:'wx'})
        staged = true
      }
      await sql`insert into video_key_actions(id,owner_id,provider,endpoint,model,saved_key,saved_endpoint,key_version,allow_style_review,expires_at)
        values(${id},${user.id},${provider},${endpoint},${model},${input.keyId || null},${input.keyId ? baseUrl : null},${version},${input.styleReview === true},now()+make_interval(mins=>${settings.oneTimeMinutes}::int))`
    } catch {
      if (staged) await unlink(handoff+'/'+id).catch(() => {})
      throw new HyperframeError('KEY_UNAVAILABLE','Could not prepare the key. Retry or use Luna.',503)
    }
    return reply({fundingId:id},201)
  } catch (error) {
    if (error instanceof HyperframeError) return reply({error:{message:error.message,code:error.code}},error.status)
    return reply({error:{message:'Could not access the provider key.'}},500)
  }
}
