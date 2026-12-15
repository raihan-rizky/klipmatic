import { notFound, redirect } from 'next/navigation'
import { HyperframeEditor } from '@/components/hyperframes/HyperframeEditor'
import { currentAppUser } from '@/lib/auth/currentUser'
import { sql } from '@/lib/db'
import { editorHref } from '@/lib/hyperframes/editorLocation'
import { HyperframeError, UUID } from '@/lib/hyperframes/errors'
import { getHyperframeProject } from '@/lib/hyperframes/projects'
import { hyperframeExportMode } from '@/lib/hyperframes/exportMode'

export const metadata = { title: 'Editor' }
export const dynamic = 'force-dynamic'

export default async function EditorPage({ searchParams }: {
  searchParams: Promise<{ project?: string | string[]; revision?: string | string[]; export?: string | string[] }>
}) {
  const { project, revision, export: exportId } = await searchParams
  if (project !== undefined && (typeof project !== 'string' || !UUID.test(project))) notFound()
  if (revision !== undefined && (!project || typeof revision !== 'string' || !UUID.test(revision))) notFound()
  const user = await currentAppUser()
  const targetExportId = typeof exportId === 'string' && UUID.test(exportId) ? exportId : undefined
  if (!user) redirect('/login?' + new URLSearchParams({ returnTo: editorHref(project, revision, targetExportId) }))
  const initial = project ? await getHyperframeProject(sql, user.id, project).catch(error => {
    if (error instanceof HyperframeError && error.status === 404) notFound()
    throw error
  }) : undefined
  if (revision && !initial?.revisions.some(item => item.id === revision)) notFound()
  return <HyperframeEditor key={project ?? 'new'} ownerId={user.id} initialProject={initial}
    targetRevisionId={revision} targetExportId={targetExportId} exportMode={hyperframeExportMode()}
    generationEnabled={process.env.HYPERFRAMES_ENABLED === 'true'} />
}
