import Link from 'next/link'
import { ArrowLeft, LogIn } from 'lucide-react'
import { CandidateList } from '@/components/CandidateList'
import { JobProgress } from '@/components/JobProgress'
import { PageHeader } from '@/components/PageHeader'
import { PreviewRenderRefresh } from '@/components/PreviewRenderRefresh'
import { StatePanel } from '@/components/StatePanel'
import { Button } from '@/components/ui/button'
import { latestThumbnailJobStatus, listCandidates, projectViewState } from '@/lib/candidates'
import { sql } from '@/lib/db'
import { errorFields, writeEvent } from '@/lib/observability'
import { currentAppUser } from '@/lib/auth/currentUser'
import { getProjectJob } from '@/lib/projectJobs'
import { HyperframeEditor } from '@/components/hyperframes/HyperframeEditor'
import { hyperframeExportMode } from '@/lib/hyperframes/exportMode'
import { getHyperframeProject } from '@/lib/hyperframes/projects'

export const metadata = { title: 'Project' }

export default async function ProjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ job?: string }>
}) {
  const { id } = await params
  const { job } = await searchParams

  const user = await currentAppUser()
  if (!user) {
    return <StatePanel title="Silakan masuk dulu." description="Masuk ke akun untuk melihat kandidat klip proyek ini." action={<Button asChild><Link href="/login"><LogIn className="mr-2 size-4" />Masuk</Link></Button>} />
  }

  const [project] = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
    ? await sql`select kind from projects where id = ${id} and user_id = ${user.id}` : []
  if (project?.kind === 'hyperframes') return <HyperframeEditor ownerId={user.id} initialProject={await getHyperframeProject(sql, user.id, id)} exportMode={hyperframeExportMode()} generationEnabled={process.env.HYPERFRAMES_ENABLED === 'true'} />

  const [candidates, thumbnailJobStatus, pipelineJob] = await Promise.all([
    listCandidates(sql, user.id, id),
    latestThumbnailJobStatus(sql, user.id, id),
    project?.kind === 'clipper' ? getProjectJob(sql, user.id, id) : Promise.resolve(null),
  ]).catch((error) => {
    writeEvent('ERROR', 'page.project.failed', {
      project_id: id,
      ...errorFields(error),
    })
    throw error
  })
  const view = projectViewState({
    hasActiveJob: Boolean(job),
    candidateCount: candidates.length,
    thumbnailJobStatus,
    pipelineJobStatus: pipelineJob?.status,
  })

  return (
    <section className="space-y-8">
      <PageHeader
        eyebrow="Project"
        title="Kandidat klip"
        description="Pilih momen dengan hook paling kuat, lalu buka editor untuk mengatur crop dan caption."
        actions={
          <Button asChild variant="secondary">
            <Link href="/">
              <ArrowLeft className="size-4" aria-hidden="true" />
              Video baru
            </Link>
          </Button>
        }
      />

      {view === 'progress' && <JobProgress projectId={id} />}
      {view === 'no-job' && (
        <StatePanel
          tone="warning"
          title="Belum ada kandidat klip."
          description="Belum ada analisis yang berjalan untuk proyek ini."
          action={
            <Button asChild variant="secondary">
              <Link href="/">Masukkan link</Link>
            </Button>
          }
        />
      )}

      {candidates.length > 0 && (
        <div>
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-lg font-black tracking-normal">Hasil teratas</h2>
            <span className="text-sm text-muted">{candidates.length} kandidat</span>
          </div>
          <PreviewRenderRefresh
            projectId={id}
            hasIncompletePreviews={candidates.some(
              (candidate) => candidate.previewStatus === 'pending' || candidate.previewStatus === 'rendering',
            )}
          />
          <CandidateList candidates={candidates} />
        </div>
      )}
    </section>
  )
}
