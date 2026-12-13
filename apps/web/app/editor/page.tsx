import { notFound, redirect } from 'next/navigation'
import { HyperframeEditor } from '@/components/hyperframes/HyperframeEditor'
import { currentAppUser } from '@/lib/auth/currentUser'
import { sql } from '@/lib/db'
import { editorHref } from '@/lib/hyperframes/editorLocation'
import { HyperframeError, UUID } from '@/lib/hyperframes/errors'
import { getHyperframeProject } from '@/lib/hyperframes/projects'

export const metadata = { title: 'Editor' }
export const dynamic = 'force-dynamic'

export default async function EditorPage({ searchParams }: {
  searchParams: Promise<{ project?: string | string[]; revision?: string | string[] }>
}) {
  const { project, revision } = await searchParams
  if (project !== undefined && (typeof project !== 'string' || !UUID.test(project))) notFound()
  if (revision !== undefined && (!project || typeof revision !== 'string' || !UUID.test(revision))) notFound()
  const user = await currentAppUser()
  if (!user) redirect('/login?' + new URLSearchParams({ returnTo: editorHref(project, revision) }))
  const initial = project ? await getHyperframeProject(sql, user.id, project).catch(error => {
    if (error instanceof HyperframeError && error.status === 404) notFound()
    throw error
  }) : undefined
  if (revision && !initial?.revisions.some(item => item.id === revision)) notFound()
  return <HyperframeEditor key={project ?? 'new'} ownerId={user.id} initialProject={initial}
    targetRevisionId={revision}
    generationEnabled={process.env.HYPERFRAMES_ENABLED === 'true'} />
}
