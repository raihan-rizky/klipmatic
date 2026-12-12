import { NextResponse } from 'next/server'
import { sql } from '@/lib/db'
import { loadAssetObject, MediaAssetError } from '@/lib/mediaAssets'
import { errorFields, withRequestLogging } from '@/lib/observability'
import { deliverMedia } from '@/lib/mediaDelivery'
import { currentAppUser } from '@/lib/auth/currentUser'

const STATUS_BY_CODE = {
  ASSET_INVALID: 400,
  ASSET_TOO_LARGE: 413,
  ASSET_QUOTA_EXCEEDED: 413,
  ASSET_NOT_FOUND: 404,
  ASSET_NOT_READY: 409,
  ASSET_READ_ONLY: 409,
} as const

export const GET = withRequestLogging<{ params: Promise<{ id: string }> }>(
  '/api/assets/[id]/content',
  async (request, ctx, log) => {
  const user = await currentAppUser()
  if (!user) return NextResponse.json({ error: { code: 'UNAUTHORIZED', message: 'Silakan masuk dulu.' } }, { status: 401 })

  try {
    const object = await loadAssetObject(sql, user.id, (await ctx.params).id)
    if (object.status !== 'ready') {
      throw new MediaAssetError('ASSET_NOT_READY', 'Media masih diproses.')
    }
    return await deliverMedia(request, object)
  } catch (error) {
    if (error instanceof MediaAssetError) {
      return NextResponse.json(
        { error: { code: error.code, message: error.message } },
        { status: STATUS_BY_CODE[error.code] },
      )
    }
    log.error('asset.content.failed', errorFields(error))
    return NextResponse.json(
      { error: { code: 'STORAGE_ERROR', message: 'Media gagal dimuat.' } },
      { status: 502 },
    )
  }
  },
)

export const HEAD = GET
