import { sceneResponse } from '@/lib/clipSceneRoute'
import { sql } from '@/lib/db'
import { tierFor } from '@/lib/generation/access'
import { startClipLayerPrompt } from '@/lib/hyperframes/layers'
import { requestBody, requireGenerationEnabled } from '@/lib/hyperframes/routes'
import { DEFAULT_DRAFT } from '@/lib/hyperframes/types'

type Context = { params: Promise<{ id: string }> }

export function POST(request: Request, { params }: Context) {
  return sceneResponse(request, 'generate', async (owner, account) => {
    requireGenerationEnabled()
    const input = await requestBody(request)
    const duration = account.operator ? DEFAULT_DRAFT.output.duration : (await tierFor(sql, account.guest)).duration
    const result = await startClipLayerPrompt(sql, owner, (await params).id, input, duration)
    return Response.json(result, { status: 202 })
  })
}
