import { listSceneSources, pinSceneSource } from '@/lib/clipSceneSources'
import { sceneResponse } from '@/lib/clipSceneRoute'
import { sql } from '@/lib/db'
import { HyperframeError } from '@/lib/hyperframes/errors'

type Context = { params: Promise<{ id: string }> }
export function GET(request: Request, { params }: Context) {
  return sceneResponse(request, 'manual', async (owner) =>
    Response.json({ sources: await listSceneSources(sql, owner, (await params).id) }),
  )
}
export function POST(request: Request, { params }: Context) {
  return sceneResponse(request, 'manual', async (owner) => {
    const input = await request.json().catch(() => null)
    if (!input || typeof input !== 'object' || Array.isArray(input))
      throw new HyperframeError('INVALID_REQUEST', 'Choose a source.')
    return Response.json(await pinSceneSource(sql, owner, (await params).id, input))
  })
}
