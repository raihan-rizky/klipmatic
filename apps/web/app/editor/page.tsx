import { notFound, redirect } from 'next/navigation'
import { STARTERS } from '@klipmatic/hyperframes/catalogue'
import { HyperframeEditor } from '@/components/hyperframes/HyperframeEditor'
import { ClipEditor } from '@/components/ClipEditor'
import { StatePanel } from '@/components/StatePanel'
import { currentAppUser } from '@/lib/auth/currentUser'
import { sql } from '@/lib/db'
import { allowance } from '@/lib/generation/allowance'
import { tierFor } from '@/lib/generation/access'
import { editorClipHref, editorHref } from '@/lib/hyperframes/editorLocation'
import { HyperframeError, UUID } from '@/lib/hyperframes/errors'
import { findCandidatePromotion } from '@/lib/hyperframes/promotion'
import { getHyperframeProject } from '@/lib/hyperframes/projects'
import { hyperframeExportMode } from '@/lib/hyperframes/exportMode'

export const metadata = { title: 'Editor' }
export const dynamic = 'force-dynamic'

export default async function EditorPage({ searchParams }: {
  searchParams: Promise<{ project?: string | string[]; revision?: string | string[]; export?: string | string[]; starter?: string | string[]; clip?: string | string[] }>
}) {
  const { project, revision, starter, export: exportId, clip } = await searchParams
  if (clip !== undefined) {
    if (typeof clip !== 'string' || !UUID.test(clip) || project !== undefined || revision !== undefined ||
        exportId !== undefined || starter !== undefined) notFound()
    const user = await currentAppUser()
    if (!user) redirect('/login?' + new URLSearchParams({ returnTo: editorClipHref(clip) }))
    const [owned] = await sql`select cl.id from clips cl join projects p on p.id = cl.project_id
      where cl.id = ${clip} and p.user_id = ${user.id} and p.kind = 'clipper' and cl.candidate_id is not null`
    if (!owned) notFound()
    const tier = user.operator ? { access: true, manual: true, export: true, generate: true } : await tierFor(sql, user.guest)
    if (!tier.access || !tier.manual) return <StatePanel title="Editor belum tersedia" description="Draf klip tetap tersimpan." />
    const promotion = await findCandidatePromotion(sql, user.id, clip)
    if (promotion) redirect(editorHref(promotion.projectId, promotion.revisionId))
    return <ClipEditor key={clip} clipId={clip} ownerId={user.id} exportMode={tier.export ? hyperframeExportMode() : 'paused'}
      generationEnabled={tier.generate && process.env.HYPERFRAMES_ENABLED === 'true'} />
  }
  const starterId = !project && STARTERS.some(item => item.id === starter) ? String(starter) : undefined
  if (project !== undefined && (typeof project !== 'string' || !UUID.test(project))) notFound()
  if (revision !== undefined && (!project || typeof revision !== 'string' || !UUID.test(revision))) notFound()
  const user = await currentAppUser()
  const targetExportId = typeof exportId === 'string' && UUID.test(exportId) ? exportId : undefined
  if (project && !user) redirect('/login?' + new URLSearchParams({ returnTo: editorHref(project, revision, targetExportId) }))
  const initial = project && user ? await getHyperframeProject(sql, user.id, project).catch(error => {
    if (error instanceof HyperframeError && error.status === 404) notFound()
    throw error
  }) : undefined
  if (revision && !initial?.revisions.some(item => item.id === revision)) notFound()
  const balance = await allowance(sql, user?.id ?? null, revision ?? initial?.activeRevisionId ?? initial?.selectedRevisionId ?? undefined, user?.operator).catch(() => null)
  return <HyperframeEditor key={project ?? starterId ?? 'new'} initialStarterId={starterId} ownerId={user?.id ?? ''} initialProject={initial} initialBalance={balance}
    targetRevisionId={revision} targetExportId={targetExportId} exportMode={hyperframeExportMode()}
    generationEnabled={process.env.HYPERFRAMES_ENABLED === 'true'} />
}
