import Link from 'next/link'
import { ArrowLeft, LogIn } from 'lucide-react'
import { CandidateList } from '@/components/CandidateList'
import { JobProgress } from '@/components/JobProgress'
import { PageHeader } from '@/components/PageHeader'
import { PreviewRenderRefresh } from '@/components/PreviewRenderRefresh'
import { StatePanel } from '@/components/StatePanel'
import { Button } from '@/components/ui/button'
import { latestThumbnailJobStatus, listCandidates, projectViewState } from '@/lib/candidates'
import { canReadClipSource } from '@/lib/clipSourceAccess'
import { sql } from '@/lib/db'
import { errorFields, writeEvent } from '@/lib/observability'
import { currentAppUser } from '@/lib/auth/currentUser'
import { getProjectJob } from '@/lib/projectJobs'
import { HyperframeEditor } from '@/components/hyperframes/HyperframeEditor'
import { allowance } from '@/lib/generation/allowance'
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
  if (project?.kind === 'hyperframes') {
    const initial = await getHyperframeProject(sql, user.id, id)
    const balance = await allowance(sql, user.id, initial.activeRevisionId ?? initial.selectedRevisionId ?? undefined, user.operator).catch(() => null)
    return <HyperframeEditor ownerId={user.id} initialProject={initial} initialBalance={balance}
      exportMode={hyperframeExportMode()} generationEnabled={process.env.HYPERFRAMES_ENABLED === 'true'} />
  }

  const [candidates, thumbnailJobStatus, pipelineJob] = await Promise.all([
    (project?.kind === 'clipper' ? canReadClipSource(sql, user) : Promise.resolve(false)).then(
      allowSource => listCandidates(sql, user.id, id, allowSource),
    ),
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
  const readyPreviews = candidates.filter(candidate => candidate.previewUrl || candidate.sourcePreviewUrl).length
  const failedPreviews = candidates.filter(candidate => candidate.previewStatus === 'failed' && !candidate.sourcePreviewUrl).length
  const hasSavedEdits = candidates.some(candidate => candidate.savedClipId)
  const activePreviews = (pipelineJob?.type === 'render_previews' && !pipelineJob.timeout &&
    (pipelineJob.status === 'queued' || pipelineJob.status === 'running')) || candidates.some(
    candidate => candidate.previewOnDemand && (candidate.previewStatus === 'pending' || candidate.previewStatus === 'rendering'),
  )

  return (
    <section className="space-y-8">
      <PageHeader
        eyebrow="Project"
        title="Kandidat klip"
        description="Pilih momen dengan hook paling kuat, lalu buka editor untuk mengatur crop dan caption."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="secondary"><Link href="/projects?view=analisis">
              <ArrowLeft className="size-4" aria-hidden="true" />Riwayat Analisis
            </Link></Button>
            <Button asChild variant="ghost"><Link href="/#url-video">Video baru</Link></Button>
          </div>
        }
      />

      {view === 'progress' && <JobProgress key={id} projectId={id} initialJobId={pipelineJob?.id} />}
      {view === 'no-job' && (
        <StatePanel
          tone="warning"
          title="Belum ada kandidat klip."
          description={pipelineJob?.status === 'done' ? 'Analisis selesai tanpa kandidat untuk video ini.' : 'Belum ada analisis yang berjalan untuk proyek ini.'}
          action={
            <Button asChild variant="secondary">
              <Link href="/">Masukkan link</Link>
            </Button>
          }
        />
      )}

      {candidates.length > 0 && (
        <section id="hasil-klip" className="scroll-mt-32" aria-labelledby="hasil-klip-title">
          <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
            <h2 id="hasil-klip-title" className="text-lg font-black tracking-normal">Hasil teratas</h2>
            <div className="space-y-1 text-sm text-muted">
              <div role="status">
                <p>{candidates.length} kandidat tersimpan</p>
                {readyPreviews > 0 && <p>{readyPreviews} pratinjau siap</p>}
                {activePreviews && <p>Menyiapkan pratinjau</p>}
                {failedPreviews > 0 && <p>{failedPreviews} pratinjau gagal</p>}
              </div>
              {hasSavedEdits && <p>Draf klip ada di <Link href="/projects?view=editor" className="font-bold underline underline-offset-4">Editor Tersimpan</Link>.</p>}
            </div>
          </div>
          <PreviewRenderRefresh projectId={id} hasIncompletePreviews={activePreviews} />
          <CandidateList candidates={candidates} />
        </section>
      )}
    </section>
  )
}
