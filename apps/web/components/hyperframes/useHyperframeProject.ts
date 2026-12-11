'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { uploadMediaAsset } from '../editor/assetUpload'
import { DEFAULT_DRAFT, type HyperframeDraft, type HyperframeProjectDto, type HyperframeRevisionDto, type SubmittedRevision } from '@/lib/hyperframes/types'

class RequestError extends Error {
  constructor(message: string, readonly code = 'NETWORK_ERROR') { super(message) }
}

async function request<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(url, { method, cache: 'no-store', headers: body === undefined ? undefined : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const data = await response.json()
  if (!response.ok) throw new RequestError(data.error?.message ?? 'Permintaan belum selesai. Coba lagi.', data.error?.code)
  return data as T
}

export function sameDraft(a: HyperframeDraft, b: HyperframeDraft): boolean {
  return a.prompt === b.prompt && a.starterId === b.starterId && a.output.width === b.output.width && a.output.height === b.output.height && a.output.duration === b.output.duration && a.assetIds.join(',') === b.assetIds.join(',')
}

export function useHyperframeProject(initial?: HyperframeProjectDto, projectId?: string) {
  const [project, setProject] = useState(initial ?? null)
  const [draft, setDraft] = useState<HyperframeDraft>(initial?.draft ?? { ...DEFAULT_DRAFT, assetIds: [] })
  const [selectedId, setSelectedId] = useState(initial?.selectedRevisionId ?? null)
  const [files, setFiles] = useState<File[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<RequestError | null>(null)
  const [connected, setConnected] = useState(true)
  const [loading, setLoading] = useState(Boolean(projectId && !initial))
  const projectRef = useRef(project)
  const draftRef = useRef(draft)
  const savedDraft = useRef(JSON.stringify(initial?.draft ?? DEFAULT_DRAFT))
  const draftVersion = useRef(initial?.draftVersion ?? 0)
  const savingChain = useRef<Promise<unknown>>(Promise.resolve())
  const locked = useRef(false)
  const createKey = useRef<string | null>(null)
  const pending = useRef<{ signature: string; url: string; body: unknown } | null>(null)
  const uploaded = useRef(new Map<File, string>())
  const selected = project?.revisions.find(revision => revision.id === selectedId) ?? null
  const dirty = !selected || !sameDraft(draft, selected.input) || files.length > 0

  const accept = useCallback((next: HyperframeProjectDto) => { projectRef.current = next; setProject(next) }, [])
  const edit = useCallback((patch: Partial<HyperframeDraft>) => {
    const baseRevisionId = selected?.sourceStatus === 'ready' ? selected.id : draftRef.current.baseRevisionId
    const next = { ...draftRef.current, baseRevisionId, ...patch }
    draftRef.current = next
    setDraft(next)
    if (error?.code !== 'DRAFT_CONFLICT') setError(null)
  }, [selected, error?.code])

  const refresh = useCallback(async () => {
    const id = projectRef.current?.id ?? projectId
    if (!id) return
    const next = await request<HyperframeProjectDto>(`/api/hyperframes/projects/${id}`)
    if (!projectRef.current) { draftRef.current = next.draft; setDraft(next.draft); savedDraft.current = JSON.stringify(next.draft); draftVersion.current = next.draftVersion; setSelectedId(next.selectedRevisionId) }
    accept(next)
    setConnected(true)
    setLoading(false)
    return next
  }, [accept, projectId])

  useEffect(() => {
    if (!projectId && !project?.id) return
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try { await refresh() } catch { if (active) { setConnected(false); setLoading(false) } }
      if (active) timer = setTimeout(poll, projectRef.current?.activeRevisionId ? 2000 : 10000)
    }
    void poll()
    const reconnect = () => { if (document.visibilityState === 'visible') void refresh().catch(() => setConnected(false)) }
    window.addEventListener('online', reconnect)
    document.addEventListener('visibilitychange', reconnect)
    return () => { active = false; clearTimeout(timer); window.removeEventListener('online', reconnect); document.removeEventListener('visibilitychange', reconnect) }
  }, [projectId, project?.id, refresh])

  const save = useCallback(async (snapshot: HyperframeDraft) => {
    const run = savingChain.current.catch(() => {}).then(async () => {
      if (!projectRef.current || JSON.stringify(snapshot) === savedDraft.current) return
      setSaving(true)
      try {
        const next = await request<HyperframeProjectDto>(`/api/hyperframes/projects/${projectRef.current.id}`, 'PATCH', { draft: snapshot, expectedVersion: draftVersion.current })
        savedDraft.current = JSON.stringify(snapshot)
        draftVersion.current = next.draftVersion
        accept(next)
      } finally { setSaving(false) }
    })
    savingChain.current = run
    await run
  }, [accept])

  useEffect(() => {
    if (!project?.id || busy || error?.code === 'DRAFT_CONFLICT' || pending.current || JSON.stringify(draft) === savedDraft.current) return
    const timer = setTimeout(() => { void save(draft).catch(cause => setError(cause)) }, 800)
    return () => clearTimeout(timer)
  }, [draft, project?.id, busy, save, error?.code])

  useEffect(() => {
    if (!files.length && JSON.stringify(draft) === savedDraft.current && !busy) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [draft, files.length, busy, saving])

  const restore = useCallback((revision: HyperframeRevisionDto) => {
    setSelectedId(revision.id)
    const next = { ...revision.input, baseRevisionId: revision.sourceStatus === 'ready' ? revision.id : revision.input.baseRevisionId }
    draftRef.current = next
    setDraft(next)
    setFiles([])
    pending.current = null
    if (error?.code !== 'DRAFT_CONFLICT') setError(null)
  }, [error?.code])

  const perform = async (work: () => Promise<void>) => {
    if (locked.current) return
    locked.current = true
    setError(null)
    try { await work() } catch (cause) { setError(cause instanceof RequestError ? cause : new RequestError(cause instanceof Error ? cause.message : 'Koneksi terputus. Coba lagi.')) }
    finally { locked.current = false; setBusy(null) }
  }

  const generate = () => perform(async () => {
    if (!draftRef.current.prompt.trim()) throw new RequestError('Tulis ide videomu terlebih dahulu.', 'PROMPT_REQUIRED')
    if (projectRef.current?.activeRevisionId) throw new RequestError('Tunggu versi yang sedang dibuat selesai.', 'PROJECT_BUSY')
    setBusy('Menyiapkan gambar')
    if (!projectRef.current) {
      createKey.current ??= sessionStorage.getItem('hyperframes:create-key') ?? crypto.randomUUID()
      sessionStorage.setItem('hyperframes:create-key', createKey.current)
      const created = await request<{ projectId: string }>('/api/hyperframes/projects', 'POST', { requestKey: createKey.current })
      const createdProject = await request<HyperframeProjectDto>(`/api/hyperframes/projects/${created.projectId}`)
      draftVersion.current = createdProject.draftVersion
      accept(createdProject)
      window.history.replaceState(window.history.state, '', `/projects/${created.projectId}`)
      sessionStorage.removeItem('hyperframes:create-key')
    }
    const id = projectRef.current!.id
    if (!pending.current) await save(draftRef.current)
    const assetIds = [...draftRef.current.assetIds]
    for (const file of files) {
      let assetId = uploaded.current.get(file)
      if (!assetId) {
        const asset = await uploadMediaAsset(id, file, progress => setBusy(`Mengunggah ${file.name}: ${Math.round(progress * 100)}%`))
        assetId = asset.id
        uploaded.current.set(file, assetId)
      }
      if (!assetIds.includes(assetId)) assetIds.push(assetId)
    }
    if (files.length) {
      const deadline = Date.now() + 120000
      while (true) {
        const listing = await request<{ assets: Array<{ id: string; status: string }> }>(`/api/projects/${id}/assets`)
        const preparing = [...uploaded.current.values()].filter(assetId => assetIds.includes(assetId)).map(assetId => listing.assets.find(asset => asset.id === assetId))
        if (preparing.some(asset => !asset || ['failed', 'expired'].includes(asset.status))) throw new RequestError('Gambar gagal diperiksa. Hapus lampiran tersebut, lalu unggah ulang.', 'ASSET_FAILED')
        if (preparing.every(asset => asset?.status === 'ready')) break
        if (Date.now() >= deadline) throw new RequestError('Gambar masih diproses. Coba buat video lagi setelah gambar siap.', 'ASSET_PENDING')
        setBusy('Memeriksa gambar')
        await new Promise(resolve => setTimeout(resolve, 1500))
      }
    }
    const snapshot = { ...draftRef.current, assetIds }
    const signature = JSON.stringify(snapshot)
    if (!pending.current || pending.current.signature !== signature) {
      await save(snapshot)
      pending.current = { signature, url: `/api/hyperframes/projects/${id}/revisions`, body: { draft: snapshot, expectedVersion: draftVersion.current, requestKey: crypto.randomUUID() } }
    }
    setBusy('Mengirim prompt')
    const submitted = await request<SubmittedRevision>(pending.current.url, 'POST', pending.current.body)
    draftVersion.current = (pending.current.body as { expectedVersion: number }).expectedVersion + 1
    pending.current = null
    draftRef.current = snapshot
    savedDraft.current = signature
    setDraft(snapshot)
    setFiles([])
    setSelectedId(submitted.revisionId)
    await refresh()
  })

  const retry = (revision: HyperframeRevisionDto, kind: 'generation' | 'render') => perform(async () => {
    setBusy(kind === 'generation' ? 'Mengulang generasi' : 'Mengulang render')
    const url = `/api/hyperframes/projects/${projectRef.current!.id}/revisions/${revision.id}/retry-${kind}`
    if (pending.current?.url !== url) pending.current = { signature: url, url, body: { requestKey: crypto.randomUUID() } }
    const submitted = await request<SubmittedRevision>(url, 'POST', pending.current.body)
    pending.current = null
    const next = await refresh()
    const result = next?.revisions.find(item => item.id === submitted.revisionId)
    if (result) restore(result)
  })

  const reloadDraft = () => perform(async () => {
    setBusy('Memuat draft tersimpan')
    const next = await refresh()
    if (next) { draftRef.current = next.draft; savedDraft.current = JSON.stringify(next.draft); draftVersion.current = next.draftVersion; setDraft(next.draft); setFiles([]); pending.current = null }
  })

  const openTimeline = async (revision: HyperframeRevisionDto): Promise<string> => {
    const result = await request<{ clipId: string }>(`/api/hyperframes/projects/${projectRef.current!.id}/revisions/${revision.id}/timeline`, 'POST', {})
    return result.clipId
  }

  return { project, draft, selected, dirty, files, setFiles, edit, restore, generate, retry, reloadDraft, openTimeline, refresh, busy, saving, saved: JSON.stringify(draft) === savedDraft.current && !files.length, error, setError, connected, loading }
}
