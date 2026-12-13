import { NextResponse } from 'next/server'
import { sql } from '@/lib/db'
import { createHyperframeProject, getHyperframeProject, saveHyperframeDraft } from '@/lib/hyperframes/projects'
import { submitHyperframeRevision, retryHyperframeGeneration, retryHyperframeRender } from '@/lib/hyperframes/revisions'
import { hyperframeRoute, requestBody, requireGenerationEnabled } from '@/lib/hyperframes/routes'
import { notFound } from '@/lib/hyperframes/errors'
import { openHyperframeTimeline, appendHyperframeRevision } from '@/lib/hyperframes/timeline'
import { deliverHyperframeArtifact } from '@/lib/hyperframes/artifacts'
import { createSourcePreview } from '@/lib/hyperframes/preview'
import { submissionReceipt } from '@/lib/hyperframes/requests'

export const GET = hyperframeRoute(async (request, path, userId) => {
  if (path.length === 3 && path[1] === 'requests') return NextResponse.json({ receipt: await submissionReceipt(sql, userId, path[0]!, path[2]!) })
  if (path.length === 4 && path[1] === 'revisions' && path[3] === 'preview') return NextResponse.json(await createSourcePreview(sql, userId, path[0]!, path[2]!))
  if (path.length === 4 && path[1] === 'revisions') return deliverHyperframeArtifact(sql, userId, path[0]!, path[2]!, path[3]!, request)
  if (path.length !== 1) notFound()
  return NextResponse.json(await getHyperframeProject(sql, userId, path[0]!))
})

export const HEAD = GET

export const PATCH = hyperframeRoute(async (request, path, userId) => {
  if (path.length !== 1) notFound()
  const body = await requestBody(request)
  return NextResponse.json(await saveHyperframeDraft(sql, userId, path[0]!, body.draft, body.expectedVersion))
})

export const POST = hyperframeRoute(async (request, path, userId) => {
  const body = await requestBody(request)
  if (path.length === 0) return NextResponse.json(await createHyperframeProject(sql, userId, body.requestKey), { status: 201 })
  if (path.length === 2 && path[1] === 'revisions') {
    requireGenerationEnabled()
    return NextResponse.json(await submitHyperframeRevision(sql, userId, path[0]!, body as any), { status: 202 })
  }
  if (path.length === 4 && path[1] === 'revisions') {
    if (path[3] === 'timeline') return NextResponse.json(body.clipId ? await appendHyperframeRevision(sql, userId, path[0]!, body.clipId, path[2]!, body.requestKey) : await openHyperframeTimeline(sql, userId, path[0]!, path[2]!))
    requireGenerationEnabled()
    if (path[3] === 'retry-generation') return NextResponse.json(await retryHyperframeGeneration(sql, userId, path[0]!, path[2]!, body.requestKey), { status: 202 })
    if (path[3] === 'retry-render') return NextResponse.json(await retryHyperframeRender(sql, userId, path[0]!, path[2]!, body.requestKey), { status: 202 })
  }
  notFound()
})
