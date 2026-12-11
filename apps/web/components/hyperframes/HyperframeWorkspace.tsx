'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import type { HyperframeProjectDto } from '@/lib/hyperframes/types'
import { PromptComposer } from './PromptComposer'
import { RevisionHistory, revisionStatus } from './RevisionHistory'
import { RevisionPreview } from './RevisionPreview'
import { StarterFonts } from './StyleSample'
import { useHyperframeProject } from './useHyperframeProject'
import styles from './hyperframes.module.css'

export function HyperframeWorkspace({ initialProject, projectId, generationEnabled = false }: { initialProject?: HyperframeProjectDto; projectId?: string; generationEnabled?: boolean }) {
  const state = useHyperframeProject(initialProject, projectId)
  const router = useRouter()
  const [opening, setOpening] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const active = state.project?.revisions.find(revision => revision.id === state.project?.activeRevisionId)
  return <div className={`${styles.scope} ${styles.workspace}`}>
    <StarterFonts />
    <header className={styles.workspaceHeader}><div><a className={styles.textLink} href="/">Kembali ke beranda</a><h1>Hyperframes</h1><p>Ubah ide menjadi video. Pilih gaya, buat versi, lalu rapikan di timeline.</p></div><span className={styles.saveState} role="status">{state.saving ? 'Menyimpan draft' : state.project ? state.saved ? 'Draft tersimpan' : 'Draft belum tersimpan' : 'Project baru'}</span></header>
    {!generationEnabled && <p className={styles.notice}>Generasi video belum diaktifkan di server ini. Kamu tetap bisa menyiapkan prompt dan memilih gaya.</p>}
    {!state.connected && <p className={styles.notice} role="status">Koneksi terputus. Prompt tetap di sini. Mencoba terhubung kembali.</p>}
    {state.loading && <p role="status">Memuat project…</p>}
    {(state.error || actionError) && <div className={styles.error} role="alert"><p>{state.error?.message ?? actionError}</p>{state.error?.code === 'DRAFT_CONFLICT' ? <button type="button" className={styles.secondary} disabled={Boolean(state.busy)} onClick={() => void state.reloadDraft()}>Muat draft tersimpan</button> : <a className={styles.textLink} href="/settings/keys">Pengaturan API key</a>}</div>}
    {(active || state.busy) && <p className={styles.notice} role="status">{state.busy ?? `v${active!.number}: ${revisionStatus(active!)}`}. Riwayat dan timeline sebelumnya tetap tersimpan.</p>}
    <div className={styles.workspaceGrid}>
      <PromptComposer draft={state.draft} files={state.files} onFiles={state.setFiles} onChange={state.edit} onSubmit={() => void state.generate()} disabled={Boolean(state.busy) || state.loading} canGenerate={generationEnabled && !active && state.error?.code !== 'DRAFT_CONFLICT'} busy={state.busy} hasRevisions={Boolean(state.project?.revisions.length)} />
      <div className={styles.results}>
        <RevisionPreview projectId={state.project?.id} revision={state.selected} draft={state.draft} dirty={state.dirty} busy={Boolean(state.busy) || Boolean(active) || opening} onRestore={() => { if (state.selected) state.restore(state.selected) }} onRetry={kind => { if (state.selected) void state.retry(state.selected, kind) }} onTimeline={() => {
          if (!state.selected) return
          setOpening(true)
          setActionError(null)
          void state.openTimeline(state.selected).then(clipId => router.push(`/clips/${clipId}`)).catch(cause => setActionError(cause instanceof Error ? cause.message : 'Timeline gagal dibuka.')).finally(() => setOpening(false))
        }} />
        <RevisionHistory revisions={state.project?.revisions ?? []} selectedId={state.selected?.id} onSelect={state.restore} disabled={Boolean(state.busy)} />
      </div>
    </div>
  </div>
}
