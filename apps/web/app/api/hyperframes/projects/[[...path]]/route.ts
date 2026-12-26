import { NextResponse } from 'next/server'
import { sql } from '@/lib/db'
import { createHyperframeProject, getHyperframeProject, saveHyperframeDraft } from '@/lib/hyperframes/projects'
import { createLegacyEditableCopy, submitHyperframeRevision, retryHyperframeGeneration, retryHyperframeRender } from '@/lib/hyperframes/revisions'
import { hyperframeRoute, requestBody, requireGenerationEnabled } from '@/lib/hyperframes/routes'
import { HyperframeError, notFound } from '@/lib/hyperframes/errors'
import { openHyperframeTimeline, appendHyperframeRevision } from '@/lib/hyperframes/timeline'
import { deliverHyperframeArtifact } from '@/lib/hyperframes/artifacts'
import { createSourcePreview } from '@/lib/hyperframes/preview'
import { submissionReceipt } from '@/lib/hyperframes/requests'
import { applyPromptResult, createBlankLayerScene, forkLayerScene, getLayerScene, promptLayer, retryLayerRun, saveLayerEdit } from '@/lib/hyperframes/layers'
import { deliverLayerAsset, snapshotLayerAsset } from '@/lib/hyperframes/layerAssets'
import { completeTimelineUpload, deliverSavedVideo, listSavedVideos, renderLayerSnapshot, reserveTimelineUpload, retryLayerExport, signTimelineUploadPart } from '@/lib/hyperframes/exports'
import { beginBrowserLayerExport, browserLayerExportStatus, resumeBrowserLayerSave, retryBrowserLayerExport, updateBrowserLayerLease } from '@/lib/hyperframes/browserLayerExports'
import { completeBrowserLayerUpload, reserveBrowserLayerUpload, signBrowserLayerPart } from '@/lib/hyperframes/browserLayerUpload'
import { hyperframeExportMode } from '@/lib/hyperframes/exportMode'
import { promoteCandidateClip } from '@/lib/hyperframes/promotion'

function requireExportMode(expected: 'browser' | 'legacy') {
  const mode = hyperframeExportMode()
  if (mode === 'paused') throw new HyperframeError('EXPORTS_PAUSED', 'Video export is temporarily paused. Saved videos are available.', 503)
  if (mode !== expected) throw new HyperframeError('BROWSER_EXPORT_REQUIRED', 'Reload the editor for the available export workflow.', 409)
}

export const GET = hyperframeRoute(async (request, path, userId) => {
  if (path.length === 0) return NextResponse.json({ videos: await listSavedVideos(sql, userId) })
  if (path[1] === 'exports') {
    if (path.length === 2) return NextResponse.json({ videos: await listSavedVideos(sql, userId, path[0]!) })
    if (path.length === 4 && path[3] === 'browser') return NextResponse.json(await browserLayerExportStatus(sql, userId, path[0]!, path[2]!))
    if (path.length === 4 && ['video','download'].includes(path[3]!)) return deliverSavedVideo(sql, userId, path[0]!, path[2]!, request, path[3] === 'download')
  }
  if (path[1] === 'revisions' && path[3] === 'layers') {
    if (path.length === 4) {
      const query = new URL(request.url).searchParams
      const raw = query.get('after')
      const cursor = raw === null ? -1 : Number(raw)
      const scene = await getLayerScene(sql, userId, path[0]!, path[2]!, Number.isSafeInteger(cursor) ? cursor : -1,
        query.get('worker') === '1', query.get('progress') ?? undefined)
      return scene ? NextResponse.json(scene) : new Response(null, { status: 204 })
    }
    if (path.length === 6 && path[4] === 'assets') return deliverLayerAsset(sql, userId, path[0]!, path[2]!, path[5]!, request)
  }
  if (path.length === 3 && path[1] === 'requests') return NextResponse.json({ receipt: await submissionReceipt(sql, userId, path[0]!, path[2]!) })
  if (path.length === 4 && path[1] === 'revisions' && path[3] === 'preview') return NextResponse.json(await createSourcePreview(sql, userId, path[0]!, path[2]!))
  if (path.length === 4 && path[1] === 'revisions') return deliverHyperframeArtifact(sql, userId, path[0]!, path[2]!, path[3]!, request)
  if (path.length !== 1) notFound()
  return NextResponse.json(await getHyperframeProject(sql, userId, path[0]!))
})

export const HEAD = GET

export const PATCH = hyperframeRoute(async (request, path, userId) => {
  if (path.length === 4 && path[1] === 'revisions' && path[3] === 'layers') {
    return NextResponse.json(await saveLayerEdit(sql, userId, path[0]!, path[2]!, await requestBody(request, 256 * 1024)))
  }
  if (path.length !== 1) notFound()
  const body = await requestBody(request)
  return NextResponse.json(await saveHyperframeDraft(sql, userId, path[0]!, body.draft, body.expectedVersion))
})

export const POST = hyperframeRoute(async (request, path, userId) => {
  const body = await requestBody(request, path[3] === 'layers' || path[1] === 'exports' ? 256 * 1024 : undefined)
  if (path.length === 0) return NextResponse.json(await createHyperframeProject(sql, userId, body.requestKey), { status: 201 })
  if (path.length === 1 && path[0] === 'promote-candidate') {
    const result = await promoteCandidateClip(sql, userId, body.clipId, body.requestKey)
    return NextResponse.json({ projectId: result.projectId, revisionId: result.revisionId, clipId: result.clipId }, { status: result.created ? 201 : 200 })
  }
  if (path[1] === 'exports') {
    if (path.length === 5 && path[3] === 'browser') {
      requireExportMode('browser')
      const [projectId, , exportId, , action] = path
      if (action === 'retry') return NextResponse.json(await retryBrowserLayerExport(sql, userId, projectId!, exportId!, body.requestKey))
      if (action === 'resume') return NextResponse.json(await resumeBrowserLayerSave(sql, userId, projectId!, exportId!, body.requestKey, body))
      if (action === 'renew' || action === 'cancel') return NextResponse.json(await updateBrowserLayerLease(sql, userId, projectId!, exportId!, body.leaseId, action))
      if (action === 'upload') return NextResponse.json(await reserveBrowserLayerUpload(sql, userId, projectId!, exportId!, body))
      if (action === 'part') return NextResponse.json(await signBrowserLayerPart(sql, userId, projectId!, exportId!, body.leaseId, body.partNumber))
      if (action === 'complete') return NextResponse.json(await completeBrowserLayerUpload(sql, userId, projectId!, exportId!, body.leaseId))
      notFound()
    }
    if (path.length === 3 && path[2] === 'upload') return NextResponse.json(await reserveTimelineUpload(sql, userId, path[0]!, body), { status: 201 })
    if (path.length === 4 && path[3] === 'part') return NextResponse.json(await signTimelineUploadPart(sql, userId, path[0]!, path[2]!, body.partNumber))
    if (path.length === 4 && path[3] === 'complete') return NextResponse.json(await completeTimelineUpload(sql, userId, path[0]!, path[2]!))
    if (path.length === 4 && path[3] === 'retry') {
      requireExportMode('legacy')
      return NextResponse.json(await retryLayerExport(sql, userId, path[0]!, path[2]!, body.requestKey), { status: 202 })
    }
    if (path.length === 4 && path[3] === 'timeline') return NextResponse.json(body.clipId
      ? await appendHyperframeRevision(sql, userId, path[0]!, body.clipId, path[2]!, body.requestKey, body.expectedVersion, true)
      : await openHyperframeTimeline(sql, userId, path[0]!, path[2]!, true))
  }
  if (path.length === 2 && path[1] === 'layers') return NextResponse.json(await createBlankLayerScene(sql, userId, path[0]!, body.draft, body.requestKey), { status: 201 })
  if (path.length === 5 && path[1] === 'revisions' && path[3] === 'layers') {
    const [projectId, , revisionId, , action] = path
    if (action === 'assets') return NextResponse.json(await snapshotLayerAsset(sql, userId, projectId!, revisionId!, body.assetId))
    if (action === 'fork') return NextResponse.json(await forkLayerScene(sql, userId, projectId!, revisionId!, body), { status: 201 })
    if (action === 'apply-prompt-result') return NextResponse.json(await applyPromptResult(sql, userId, projectId!, revisionId!, body))
    if (action === 'browser-export') {
      requireExportMode('browser')
      return NextResponse.json(await beginBrowserLayerExport(sql, userId, projectId!, revisionId!, { document: body.document, requestKey: body.requestKey }))
    }
    if (action === 'render') {
      requireExportMode('legacy')
      return NextResponse.json(await renderLayerSnapshot(sql, userId, projectId!, revisionId!, body), { status: 202 })
    }
    requireGenerationEnabled()
    if (action === 'prompt') return NextResponse.json(await promptLayer(sql, userId, projectId!, revisionId!, body), { status: 202 })
    if (action === 'retry') return NextResponse.json(await retryLayerRun(sql, userId, projectId!, revisionId!, body.runId, body.requestKey, body.fundingId), { status: 202 })
    if (action === 'resume') return NextResponse.json(await retryLayerRun(sql, userId, projectId!, revisionId!, null, body.requestKey, body.fundingId), { status: 202 })
  }
  if (path.length === 2 && path[1] === 'revisions') {
    requireGenerationEnabled()
    return NextResponse.json(await submitHyperframeRevision(sql, userId, path[0]!, body as any), { status: 202 })
  }
  if (path.length === 4 && path[1] === 'revisions') {
    if (path[3] === 'editable-copy') {
      requireGenerationEnabled()
      return NextResponse.json(await createLegacyEditableCopy(sql, userId, path[0]!, path[2]!, body.requestKey), { status: 202 })
    }
    if (path[3] === 'timeline') return NextResponse.json(body.clipId
      ? await appendHyperframeRevision(sql, userId, path[0]!, body.clipId, path[2]!, body.requestKey, body.expectedVersion)
      : await openHyperframeTimeline(sql, userId, path[0]!, path[2]!))
    if (path[3] === 'retry-render') {
      requireExportMode('legacy')
      return NextResponse.json(await retryHyperframeRender(sql, userId, path[0]!, path[2]!, body.requestKey), { status: 202 })
    }
    requireGenerationEnabled()
    if (path[3] === 'retry-generation') return NextResponse.json(await retryHyperframeGeneration(sql, userId, path[0]!, path[2]!, body.requestKey, body.fundingId), { status: 202 })
  }
  notFound()
})
