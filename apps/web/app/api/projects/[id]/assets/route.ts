import { NextResponse } from 'next/server'
import { sql } from '@/lib/db'
import {
  createMediaUpload,
  listProjectUploads,
  MediaAssetError,
  type CreateMediaUploadInput,
} from '@/lib/mediaAssets'
import { errorFields, type RequestLogger, withRequestLogging } from '@/lib/observability'
import { currentAppUser } from '@/lib/auth/currentUser'
import { asCreator } from '@/lib/generation/creator'

const STATUS_BY_CODE = {
  ASSET_INVALID: 400,
  ASSET_TOO_LARGE: 413,
  ASSET_QUOTA_EXCEEDED: 413,
  ASSET_NOT_FOUND: 404,
  ASSET_NOT_READY: 409,
  ASSET_READ_ONLY: 409,
} as const

function unauthorized() {
  return NextResponse.json(
    { error: { code: 'UNAUTHORIZED', message: 'Silakan masuk dulu.' } },
    { status: 401 },
  )
}

function failure(error: unknown, event: string, log: RequestLogger) {
  if (error instanceof MediaAssetError) {
    return NextResponse.json(
      { error: { code: error.code, message: error.message } },
      { status: STATUS_BY_CODE[error.code] },
    )
  }
  log.error(event, errorFields(error))
  return NextResponse.json(
    { error: { code: 'INTERNAL', message: 'Media project gagal diproses.' } },
    { status: 500 },
  )
}

export const GET = withRequestLogging<{ params: Promise<{ id: string }> }>(
  '/api/projects/[id]/assets',
  async (_request, ctx, log) => {
  const user = await currentAppUser()
  if (!user) return unauthorized()
  try {
    const result = await listProjectUploads(sql, user.id, (await ctx.params).id)
    return NextResponse.json(user.operator
      ? { ...result, usage: { ...result.usage, limitBytes: null } }
      : result)
  } catch (error) {
    return failure(error, 'asset.list.failed', log)
  }
  },
)

export const POST = withRequestLogging<{ params: Promise<{ id: string }> }>(
  '/api/projects/[id]/assets',
  async (request, ctx, log) => {
  const user = await currentAppUser()
  if (!user) return unauthorized()
  const input = (await request.json().catch(() => ({}))) as CreateMediaUploadInput
  const { id } = await ctx.params
  try {
    return NextResponse.json(
      await asCreator(user, () => createMediaUpload(sql, user.id, id, input)),
      { status: 201 },
    )
  } catch (error) {
    return failure(error, 'asset.create.failed', log)
  }
  },
)
