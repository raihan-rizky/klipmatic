'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { uploadMediaAsset } from '../editor/assetUpload'
import { DEFAULT_DRAFT, type HyperframeDraft, type HyperframeProjectDto, type HyperframeRevisionDto, type SubmittedRevision } from '@/lib/hyperframes/types'

class RequestError extends Error {
  constructor(message: string, readonly code = 'NETWORK_ERROR', readonly status = 0) { super(message) }
}

async function request<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(url, { method, cache: 'no-store', headers: body === undefined ? undefined : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const data = await response.json()
  if (!response.ok) throw new RequestError(data.error?.message ?? 'Permintaan belum selesai. Coba lagi.', data.error?.code, response.status)
  return data as T
}

export function sameDraft(a: HyperframeDraft, b: HyperframeDraft): boolean {
  return a.prompt === b.prompt && a.starterId === b.starterId && a.generationMode === b.generationMode &&
    (a.generationQuality ?? 'max') === (b.generationQuality ?? 'max') &&
    a.motionStyleId === b.motionStyleId && a.styleProfileId === b.styleProfileId &&
    (a.refinePrompts !== false) === (b.refinePrompts !== false) &&
    (a.layerStyleId ?? null) === (b.layerStyleId ?? null) &&
    (a.layerPresentation ?? 'separate') === (b.layerPresentation ?? 'separate') && a.output.width === b.output.width &&
    a.output.height === b.output.height && a.output.duration === b.output.duration && a.assetIds.join(',') === b.assetIds.join(',')
}

interface ProjectOptions {
  initialStarterId?: string
  ownerId?: string
  onOwner?: (id: string) => void
  duration?: HyperframeDraft['output']['duration']
  initialRevisionId?: string
  onProjectCreated?: (projectId: string) => void
  onRevisionSubmitted?: (projectId: string, revisionId: string, layered?: boolean) => void
}

type PendingSubmission = { originRevisionId?: string | null; url: string; body: { requestKey: string; fundingId?: string; draft?: HyperframeDraft; expectedVersion?: number } }

async function lookupReceipt(id: string, submission: PendingSubmission) {
  const { receipt } = await request<{ receipt: SubmittedRevision | null }>(`/api/hyperframes/projects/${id}/requests/${submission.body.requestKey}`)
  return receipt
}

export function useHyperframeProject(initial?: HyperframeProjectDto, projectId?: string, options: ProjectOptions = {}) {
  const [project, setProject] = useState(initial ?? null)
  const [draft, setDraft] = useState<HyperframeDraft>(initial?.draft ?? { ...DEFAULT_DRAFT, assetIds: [], starterId: options.initialStarterId ?? null,
    output: { ...DEFAULT_DRAFT.output, duration: options.duration ?? DEFAULT_DRAFT.output.duration } })
  const [selectedId, setSelectedId] = useState(options.initialRevisionId ?? initial?.selectedRevisionId ?? null)
  const [files, setFiles] = useState<File[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<RequestError | null>(null)
  const [connected, setConnected] = useState(true)
  const [loading, setLoading] = useState(Boolean(projectId && !initial))
  const [canOpenTarget, setCanOpenTarget] = useState(!projectId && !initial)
  const readVersion = useRef(0)
  const onSubmitted = useRef(options.onRevisionSubmitted)
  onSubmitted.current = options.onRevisionSubmitted
  const projectRef = useRef(project)
  const draftRef = useRef(draft)
  const savedDraft = useRef(JSON.stringify(initial?.draft ?? DEFAULT_DRAFT))
  const draftVersion = useRef(initial?.draftVersion ?? 0)
  const savingChain = useRef<Promise<unknown>>(Promise.resolve())
  const locked = useRef(false)
  const createKey = useRef<string | null>(null)
  const pending = useRef<PendingSubmission | null>(null)
  const owner = useRef(options.ownerId)
  const pendingStorageKey = useCallback((id: string) => owner.current ? `hyperframes:${owner.current}:${id}:pending` : null, [])
  const remember = useCallback((id: string, value: PendingSubmission | null) => {
    pending.current = value
    setCanOpenTarget(!value)
    const storageKey = pendingStorageKey(id)
    if (!storageKey) return
    if (value) sessionStorage.setItem(storageKey, JSON.stringify(value))
    else sessionStorage.removeItem(storageKey)
  }, [pendingStorageKey])
  const recover = useCallback((id: string) => {
    const storageKey = pendingStorageKey(id)
    if (!pending.current && storageKey) {
      const raw = sessionStorage.getItem(storageKey)
      if (raw) {
        try {
          const saved: PendingSubmission = JSON.parse(raw)
          const base = `/api/hyperframes/projects/${id}/revisions`
          const retry = /^\/[\da-f-]{36}\/retry-(?:generation|render)$/
          if (typeof saved.body?.requestKey === 'string' && (saved.url === base || (saved.url.startsWith(base) && retry.test(saved.url.slice(base.length))))) pending.current = saved
        } catch { sessionStorage.removeItem(storageKey) }
      }
    }
    return pending.current
  }, [pendingStorageKey])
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
    const read = ++readVersion.current
    const outstanding = recover(id)
    if (!outstanding) setCanOpenTarget(true)
    const next = await request<HyperframeProjectDto>(`/api/hyperframes/projects/${id}`)
    if (read !== readVersion.current) return projectRef.current
    if (!projectRef.current) { draftRef.current = next.draft; setDraft(next.draft); savedDraft.current = JSON.stringify(next.draft); draftVersion.current = next.draftVersion; setSelectedId(options.initialRevisionId ?? next.selectedRevisionId) }
    accept(next)
    if (outstanding && !locked.current) {
      const receipt = await lookupReceipt(id, outstanding)
      if (read !== readVersion.current) return projectRef.current
      if (receipt && !locked.current && pending.current === outstanding) {
        remember(id, null)
        const { draft: submittedDraft, expectedVersion } = outstanding.body
        if (submittedDraft && expectedVersion !== undefined && draftVersion.current <= expectedVersion) {
          savedDraft.current = JSON.stringify(submittedDraft)
          draftVersion.current = expectedVersion + 1
        }
        const target = options.initialRevisionId
        if (!target || target === outstanding.originRevisionId || target === receipt.revisionId) {
          setSelectedId(receipt.revisionId)
          if (receipt.layered) onSubmitted.current?.(id, receipt.revisionId, true)
          else onSubmitted.current?.(id, receipt.revisionId)
        }
        setError(current => current?.code === 'NETWORK_ERROR' ? null : current)
      }
    }
    setConnected(true)
    setLoading(false)
    return next
  }, [accept, projectId, options.initialRevisionId, recover, remember])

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
    return () => { active = false; readVersion.current++; clearTimeout(timer); window.removeEventListener('online', reconnect); document.removeEventListener('visibilitychange', reconnect) }
  }, [projectId, project?.id, refresh])

  const save = useCallback(async (snapshot: HyperframeDraft) => {
    const run = savingChain.current.catch(() => {}).then(async () => {
      if (!projectRef.current || JSON.stringify(snapshot) === savedDraft.current) return
      setSaving(true)
      try {
        const next = await request<HyperframeProjectDto>(`/api/hyperframes/projects/${projectRef.current.id}`, 'PATCH', { draft: snapshot, expectedVersion: draftVersion.current })
        savedDraft.current = JSON.stringify(snapshot)
        draftVersion.current = next.draftVersion
        readVersion.current++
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
    const next = {
      ...revision.input, refinePrompts: draftRef.current.refinePrompts,
      baseRevisionId: revision.sourceStatus === 'ready' ? revision.id : revision.input.baseRevisionId,
    }
    draftRef.current = next
    setDraft(next)
    setFiles([])
    if (error?.code !== 'DRAFT_CONFLICT') setError(null)
  }, [error?.code])

  const perform = async (work: () => Promise<void>) => {
    if (locked.current) return
    locked.current = true
    setError(null)
    try { await work() } catch (cause) { setError(cause instanceof RequestError ? cause : new RequestError(cause instanceof Error ? cause.message : 'Koneksi terputus. Coba lagi.')) }
    finally { locked.current = false; setBusy(null) }
  }

  const sendSubmission = async (id: string, submission: PendingSubmission, recovering = false, selectedFunding: string | null = submission.body.fundingId ?? null) => {
    let result: SubmittedRevision
    const receipt = recovering && owner.current ? await lookupReceipt(id, submission) : null
    if (!receipt && selectedFunding !== (submission.body.fundingId ?? null)) {
      remember(id, null)
      throw new RequestError('The previous request could not be confirmed. Check version history, then submit with your selected provider.', 'FUNDING_CHANGED')
    }
    try {
      result = receipt ?? await request<SubmittedRevision>(submission.url, 'POST', submission.body)
    } catch (cause) {
      if (cause instanceof RequestError && cause.status >= 400 && cause.status < 500 && ![408, 429].includes(cause.status)) {
        remember(id, null)
      }
      throw cause
    }
    remember(id, null)
    readVersion.current++
    setSelectedId(result.revisionId)
    if (result.layered) onSubmitted.current?.(id, result.revisionId, true)
    else onSubmitted.current?.(id, result.revisionId)
    return result
  }

  const creatingProject = useRef<Promise<string> | null>(null)
  const ensureProject = async (): Promise<string> => {
    if (projectRef.current) return projectRef.current.id
    if (creatingProject.current) return creatingProject.current
    const pendingProject = (async () => {
      if (owner.current === '') {
        const begin = () => request<{ owner: string }>('/api/generation', 'POST', {})
        const session = navigator.locks ? await navigator.locks.request('klipmatic-guest', begin) : await begin()
        owner.current = session.owner
        options.onOwner?.(session.owner)
      }
      const draftId = window.history.state?.hyperframeDraftId ?? crypto.randomUUID()
      window.history.replaceState({ ...window.history.state, hyperframeDraftId: draftId }, '')
      const storageKey = `hyperframes:${owner.current ?? 'workspace'}:${draftId}:create`
      createKey.current ??= sessionStorage.getItem(storageKey) ?? crypto.randomUUID()
      sessionStorage.setItem(storageKey, createKey.current)
      const created = await request<{ projectId: string }>('/api/hyperframes/projects', 'POST', { requestKey: createKey.current })
      if (options.onProjectCreated) options.onProjectCreated(created.projectId)
      else window.history.replaceState(null, '', `/projects/${created.projectId}`)
      const createdProject = await request<HyperframeProjectDto>(`/api/hyperframes/projects/${created.projectId}`)
      draftVersion.current = createdProject.draftVersion
      accept(createdProject)
      sessionStorage.removeItem(storageKey)
      return createdProject.id
    })()
    creatingProject.current = pendingProject
    try { return await pendingProject } finally { creatingProject.current = null }
  }

  async function draftWithUploads(id: string): Promise<HyperframeDraft> {
    const assetIds = [...draftRef.current.assetIds]
    const stagedIds = new Set<string>()
    for (const file of files) {
      let assetId = uploaded.current.get(file)
      if (!assetId) {
        const asset = await uploadMediaAsset(id, file, progress => setBusy(`Mengunggah ${file.name}: ${Math.round(progress * 100)}%`))
        assetId = asset.id
        uploaded.current.set(file, assetId)
      }
      stagedIds.add(assetId)
      if (!assetIds.includes(assetId)) assetIds.push(assetId)
    }
    if (stagedIds.size) {
      const deadline = Date.now() + 120000
      while (true) {
        const listing = await request<{ assets: Array<{ id: string; status: string }> }>(`/api/projects/${id}/assets`)
        const preparing = [...stagedIds].map(assetId => listing.assets.find(asset => asset.id === assetId))
        if (preparing.some(asset => !asset || ['failed', 'expired'].includes(asset.status))) {
          throw new RequestError('Gambar gagal diperiksa. Hapus lampiran tersebut, lalu unggah ulang.', 'ASSET_FAILED')
        }
        if (preparing.every(asset => asset?.status === 'ready')) break
        if (Date.now() >= deadline) throw new RequestError('Gambar masih diproses. Coba lagi setelah gambar siap.', 'ASSET_PENDING')
        setBusy('Memeriksa gambar')
        await new Promise(resolve => setTimeout(resolve, 1500))
      }
    }
    return { ...draftRef.current, assetIds }
  }

  const saveDraft = () => perform(async () => {
    const existingId = projectRef.current?.id
    if (existingId && recover(existingId)) throw new RequestError('Tunggu permintaan aktif selesai untuk menyimpan draf.', 'PROJECT_BUSY')
    if (!existingId && !draftRef.current.prompt.trim() && !files.length) return
    setBusy('Menyimpan draf')
    const id = await ensureProject()
    const snapshot = await draftWithUploads(id)
    await save(snapshot)
    draftRef.current = snapshot
    setDraft(snapshot)
    setFiles([])
  })

  const generate = (baseRevisionId?: string, fundingId?: string) => perform(async () => {
    const existingId = projectRef.current?.id
    const outstanding = existingId && recover(existingId)
    if (existingId && outstanding) {
      setBusy('Memulihkan permintaan')
      await sendSubmission(existingId, outstanding, true, fundingId ?? null)
      const next = await refresh()
      if (next && outstanding.body.draft && sameDraft(draftRef.current, outstanding.body.draft)) {
        draftVersion.current = outstanding.body.expectedVersion! + 1
        savedDraft.current = JSON.stringify(outstanding.body.draft)
        setFiles([])
      }
      return
    }
    if (!draftRef.current.prompt.trim()) throw new RequestError('Tulis ide videomu terlebih dahulu.', 'PROMPT_REQUIRED')
    if (projectRef.current?.activeRevisionId) throw new RequestError('Tunggu versi yang sedang dibuat selesai.', 'PROJECT_BUSY')
    setBusy('Menyiapkan gambar')
    const id = await ensureProject()
    if (!pending.current) await save(draftRef.current)
    const uploadedDraft = await draftWithUploads(id)
    const snapshot = { ...uploadedDraft, generationQuality: uploadedDraft.generationQuality ?? 'max' as const, baseRevisionId: baseRevisionId ?? (uploadedDraft.generationMode ? null : uploadedDraft.baseRevisionId) }
    const signature = JSON.stringify(snapshot)
    await save(snapshot)
    remember(id, { originRevisionId: selectedId, url: `/api/hyperframes/projects/${id}/revisions`, body: { draft: snapshot, expectedVersion: draftVersion.current, requestKey: crypto.randomUUID(), fundingId } })
    setBusy('Mengirim prompt')
    const submission = pending.current!
    await sendSubmission(id, submission)
    draftVersion.current = submission.body.expectedVersion! + 1
    draftRef.current = snapshot
    savedDraft.current = signature
    setDraft(snapshot)
    setFiles([])
    await refresh()
  })

  const retry = (revision: HyperframeRevisionDto, kind: 'generation' | 'render', fundingId?: string) => perform(async () => {
    setBusy(kind === 'generation' ? 'Mengulang generasi' : 'Mengulang render')
    const url = `/api/hyperframes/projects/${projectRef.current!.id}/revisions/${revision.id}/retry-${kind}`
    const id = projectRef.current!.id
    const outstanding = recover(id)
    if (!outstanding) remember(id, { originRevisionId: revision.id, url, body: { requestKey: crypto.randomUUID(), fundingId } })
    await sendSubmission(id, pending.current!, !!outstanding, fundingId ?? null)
    await refresh()
  })

  const reloadDraft = () => perform(async () => {
    setBusy('Memuat draft tersimpan')
    const next = await refresh()
    if (next) { draftRef.current = next.draft; savedDraft.current = JSON.stringify(next.draft); draftVersion.current = next.draftVersion; setDraft(next.draft); setFiles([]); remember(next.id, null) }
  })

  const openTimeline = useCallback(async (revision: HyperframeRevisionDto): Promise<string> => {
    const result = await request<{ clipId: string }>(`/api/hyperframes/projects/${projectRef.current!.id}/revisions/${revision.id}/timeline`, 'POST', {})
    return result.clipId
  }, [])

  return { project, draft, selected, dirty, files, setFiles, edit, restore, generate, saveDraft, retry, reloadDraft, openTimeline, ensureProject, canOpenTarget, refresh, busy, saving, saved: JSON.stringify(draft) === savedDraft.current && !files.length, error, setError, connected, loading }
}
