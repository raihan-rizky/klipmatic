import { deliverSceneImage } from '@/lib/clipSceneSources'
import { sceneResponse } from '@/lib/clipSceneRoute'
import { sql } from '@/lib/db'

export function GET(
  request: Request,
  { params }: { params: Promise<{ id: string; sourceId: string; assetId: string }> },
) {
  return sceneResponse(request, 'preview', async (owner) => {
    const { id, sourceId, assetId } = await params
    return deliverSceneImage(sql, owner, id, sourceId, assetId, request)
  })
}
