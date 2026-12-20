import { notFound, redirect } from 'next/navigation'
import { STARTERS } from '@klipmatic/hyperframes/catalogue'
import { HyperframeEditor } from '@/components/hyperframes/HyperframeEditor'
import { currentAppUser } from '@/lib/auth/currentUser'
import { sql } from '@/lib/db'
import { allowance } from '@/lib/generation/allowance'
import { editorHref } from '@/lib/hyperframes/editorLocation'
import { HyperframeError, UUID } from '@/lib/hyperframes/errors'
import { getHyperframeProject } from '@/lib/hyperframes/projects'
import { hyperframeExportMode } from '@/lib/hyperframes/exportMode'

export const metadata = { title: 'Editor' }
export const dynamic = 'force-dynamic'

export default async function EditorPage({ searchParams }: {
  searchParams: Promise<{ project?: string | string[]; revision?: string | string[]; export?: string | string[]; starter?: string | string[] }>
}) {
  const { project, revision, starter, export: exportId } = await searchParams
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
