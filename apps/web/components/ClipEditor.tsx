'use client'

import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  applyTimelineCommand,
  type ClipStyle,
  type TimelineCommand,
  type TimelineContext,
  type VisualTransform,
} from '@klipmatic/engine'
import { StatePanel } from '@/components/StatePanel'
import { Button } from '@/components/ui/button'
import { CaptionControls } from '@/components/editor/CaptionControls'
import { ClipStylePanel } from '@/components/editor/ClipStylePanel'
import { ClipTimelineLayerActions } from '@/components/editor/ClipTimelineLayerActions'
import { CropControls } from '@/components/editor/CropControls'
import { EditorHeader } from '@/components/editor/EditorHeader'
import { EditorToasts } from '@/components/editor/EditorToasts'
import { EditorWorkspace } from '@/components/editor/EditorWorkspace'
import {
  createEditorHistory,
  editorHistoryReducer,
} from '@/components/editor/editorHistory'
import { editorViewState } from '@/components/editor/editorViewState'
import { LayerInspector } from '@/components/editor/LayerInspector'
import { SceneSourcePicker, type ScenePin } from '@/components/editor/SceneSourcePicker'
import { useScenePlacementEditor } from '@/components/editor/ScenePlacementEditor'
import { sceneMediaAssets } from '@/lib/scenePlacementMedia'
import { MediaLibrary } from '@/components/editor/MediaLibrary'
import { GeneratedMedia } from '@/components/editor/GeneratedMedia'
import { SavedEditorPrompt } from '@/components/hyperframes/EditorPromptPanel'
import type {
  CanvasSelection,
  CanvasSelectionCommit,
} from '@/components/editor/CanvasSelectionOverlay'
import {
  TimelineEditor,
  type TimelineSelection,
  type TimelineTransport,
} from '@/components/editor/TimelineEditor'
import { TimelinePreview } from '@/components/editor/TimelinePreview'
import { ShortcutHelpDialog } from '@/components/editor/ShortcutHelpDialog'
import { useGlobalShortcuts } from '@/components/editor/useGlobalShortcuts'
import { useEditorAutosave } from '@/components/editor/useEditorAutosave'
import { useToasts } from '@/components/editor/useToasts'
import type { ClipEditorPayload } from '@/lib/clipTypes'
import type { ClipLayerCommand } from '@/lib/clipTimelineLayers'
import { createPreviewClip } from '@/lib/candidatePreviewClient'
import { BUILTIN_MEDIA, getBuiltInAsset } from '@/lib/builtinMedia'
import { browserExportSupport, exportClipMp4 } from '@/lib/browserExport'
import { detectFaceFocusX } from '@/lib/faceFocus'
import { historyHref } from '@/lib/history'
import { downloadEncodedTimeline, saveEncodedTimeline, type EncodedTimelineExport } from '@/lib/hyperframes/browserSave'
import { deleteTimelineDraft, readTimelineDrafts, storeTimelineDraft } from '@/lib/hyperframes/browserTimelineDrafts'

type GeneratedMediaRequest = { mediaId: string; savedExport: boolean; requestKey: string; expectedVersion?: number }

interface ClipEditorProps {
  clipId: string
  ownerId?: string
  exportMode?: import('@/lib/hyperframes/exportMode').HyperframeExportMode
  generationEnabled?: boolean
  promptPanel?: ReactNode
}

export function ClipEditor(props: ClipEditorProps) {
  return <ClipEditorSession key={`${props.ownerId ?? ''}:${props.clipId}`} {...props} />
}

function ClipEditorSession({ clipId, ownerId, generationEnabled = false, exportMode, promptPanel }: ClipEditorProps) {
  const [payload, setPayload] = useState<ClipEditorPayload | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [retrying, setRetrying] = useState(false)

  useEffect(() => {
    let active = true
    let pollTimer: number | null = null

    function pollAgain() {
      pollTimer = window.setTimeout(() => void load(), 2000)
    }

    async function load() {
      try {
        const response = await fetch(`/api/clips/${clipId}`, {
          cache: 'no-store',
        })
        const body = (await response.json().catch(() => ({}))) as
          | ClipEditorPayload
          | { error?: { message?: string } }
        if (!active) return
        if (!response.ok || !('clip' in body)) {
          if (!('segment' in body)) {
            setError(
              'error' in body
                ? body.error?.message ?? 'Editor gagal dimuat.'
                : 'Editor gagal dimuat.',
            )
          }
          pollAgain()
          return
        }
        setError(null)
        setPayload(body)
        if (body.segment.status === 'pending' || (body.segment.status === 'ready' && !body.segment.url)) pollAgain()
      } catch {
        if (!active) return
        setError('Koneksi ke editor terputus.')
        pollAgain()
      }
    }

    void load()
    return () => {
      active = false
      if (pollTimer !== null) window.clearTimeout(pollTimer)
    }
  }, [clipId, reload])

  async function prepareSegmentAgain() {
    if (!payload?.clip.candidateId || retrying) return
    setRetrying(true)
    try {
      await createPreviewClip(payload.clip.candidateId, undefined, clipId)
      setPayload(null)
      setError(null)
      setReload(value => value + 1)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Potongan video belum bisa disiapkan.')
    } finally {
      setRetrying(false)
    }
  }

  const view = editorViewState(
    payload,
    payload?.clip.editSpec ?? null,
    error,
  )
  if (view === 'error') {
    return (
      <StatePanel
        tone="danger"
        title="Editor gagal dimuat"
        description={error ?? 'Coba buka kembali kandidat dari halaman project.'}
      />
    )
  }
  if (view === 'loading') {
    return (
      <StatePanel
        busy
        title="Memuat editor"
        description="Menyiapkan edit spec dan status klip."
      />
    )
  }
  if (view === 'failed') {
    return (
      <StatePanel
        tone="danger"
        title={payload?.segment.errorCode === 'SOURCE_FIXTURE' ? 'Media asli tidak tersedia' : 'Segmen video gagal disiapkan'}
        description={payload?.segment.errorCode === 'SOURCE_FIXTURE'
          ? 'Upstream memblokir pengambilan video asli. Fixture lokal tidak dapat diekspor sebagai video asli.'
          : error ?? 'Siapkan ulang potongan sumber untuk membuka draf ini.'}
        action={payload?.clip.candidateId && payload.segment.errorCode !== 'SOURCE_FIXTURE' ? (
          <Button type="button" className="min-h-11" disabled={retrying} onClick={() => void prepareSegmentAgain()}>
            {retrying ? 'Menyiapkan video…' : 'Siapkan ulang video'}
          </Button>
        ) : undefined}
      />
    )
  }
  if (view === 'preparing') {
    return (
      <StatePanel
        busy
        title={payload?.clip.title ?? 'Menyiapkan potongan video'}
        description={
          error
            ? `${error} Mencoba lagi otomatis.`
            : 'Worker sedang mengambil rentang video yang kamu pilih.'
        }
      />
    )
  }
  return (
    <ReadyClipEditor clipId={clipId} ownerId={ownerId} payload={payload!} mediaUrl={payload!.segment.url!}
      exportPaused={exportMode === 'paused'}
      promptPanel={promptPanel ?? (ownerId && payload?.clip.originRevisionId
        ? <SavedEditorPrompt key={payload.clip.projectId} projectId={payload.clip.projectId} ownerId={ownerId} enabled={generationEnabled} exportMode={exportMode} />
        : undefined)} />
  )
}

function ReadyClipEditor({
  clipId,
  ownerId,
  payload,
  mediaUrl,
  exportPaused,
  promptPanel,
}: {
  clipId: string
  ownerId?: string
  payload: ClipEditorPayload
  mediaUrl: string
  exportPaused: boolean
  promptPanel?: ReactNode
}) {
  const [history, historyDispatch] = useReducer(
    editorHistoryReducer,
    payload.clip.editSpec,
    createEditorHistory,
  )
  const [assets, setAssets] = useState(payload.assets)
  const [reframeSuggestion, setReframeSuggestion] = useState(payload.reframeSuggestion)
  const [trackingPending, setTrackingPending] = useState(Boolean(payload.trackingPending))
  useEffect(() => {
    if (!payload.trackingPending) return
    const request = new AbortController()
    const deadline = Date.now() + 180_000
    let timer: number | undefined

    async function pollFraming() {
      try {
        const response = await fetch(`/api/clips/${clipId}?view=framing`, { signal: request.signal, cache: 'no-store' })
        if (response.ok) {
          const result = await response.json() as { pending: boolean; reframeSuggestion?: ClipEditorPayload['reframeSuggestion'] }
          if (request.signal.aborted) return
          if (result.reframeSuggestion) setReframeSuggestion(result.reframeSuggestion)
          if (!result.pending) {
            setTrackingPending(false)
            return
          }
        } else if (response.status === 401 || response.status === 404) {
          setTrackingPending(false)
          return
        }
      } catch { /* Retry while the existing preview job settles. */ }
      if (request.signal.aborted) return
      if (Date.now() < deadline) timer = window.setTimeout(() => void pollFraming(), 2500)
      else setTrackingPending(false)
    }

    void pollFraming()
    return () => { request.abort(); window.clearTimeout(timer) }
  }, [clipId, payload.trackingPending])
  const [generatedRevisions, setGeneratedRevisions] = useState(payload.generatedRevisions ?? [])
  const [appendPending, setAppendPending] = useState<GeneratedMediaRequest | null>(null)
  const [appendError, setAppendError] = useState<string | null>(null)
  const [appendConflict, setAppendConflict] = useState(false)
  const [appendWorking, setAppendWorking] = useState(false)
  const generatedIds = useMemo(() => new Set(generatedRevisions.map(revision => revision.assetId)), [generatedRevisions])

  const mediaRefresh = useRef(0)
  const refreshGeneratedMedia = useCallback(async (signal?: AbortSignal) => {
    const request = ++mediaRefresh.current
    try {
      const response = await fetch(`/api/clips/${clipId}`, { cache: 'no-store', signal })
      if (!response.ok) return
      const next = await response.json() as ClipEditorPayload
      if (request !== mediaRefresh.current || signal?.aborted || !next.generatedRevisions) return
      const ids = new Set(next.generatedRevisions.map(revision => revision.assetId))
      setGeneratedRevisions(next.generatedRevisions)
      setAssets(current => [...current.filter(asset => !ids.has(asset.id)), ...next.assets.filter(asset => ids.has(asset.id))])
    } catch { /* The timeline remains usable while polling reconnects. */ }
  }, [clipId])
  useEffect(() => {
    if (!payload.clip.originRevisionId) return
    const controller = new AbortController()
    const timer = window.setInterval(() => void refreshGeneratedMedia(controller.signal), 10000)
    return () => { controller.abort(); window.clearInterval(timer) }
  }, [payload.clip.originRevisionId, refreshGeneratedMedia])
  const initialTrack = history.present.timeline.tracks.find(
    (track) => track.id === history.present.timeline.primaryTrackId,
  )
  const [selected, setSelected] = useState<TimelineSelection | null>(() =>
    initialTrack?.clips[0]
      ? {
          kind: 'clip',
          trackId: initialTrack.id,
          clipId: initialTrack.clips[0].id,
        }
      : null,
  )
  const [playhead, setPlayhead] = useState(() =>
    Math.min(10, payload.clip.editSpec.timeline.duration / 2),
  )
  const [playing, setPlaying] = useState(false)
  const [auditionStyle, setAuditionStyle] = useState<ClipStyle | null | undefined>()
  const preAuditionPlayhead = useRef<number | null>(null)
  const { toasts, showToast, dismissToast } = useToasts()
  const [error, setError] = useState<string | null>(null)
  const [expiredMediaError, setExpiredMediaError] = useState<string | null>(null)
  const [exportPhase, setExportPhase] = useState<'encoding' | 'uploading' | null>(null)
  const [unsavedExports, setUnsavedExports] = useState<Array<{ file: EncodedTimelineExport; error?: string }>>([])
  const exportInProgress = useRef(false)
  const uploadAbort = useRef<AbortController | null>(null)
  const removedExports = useRef(new Set<string>())
  const timelineDraftScope = useMemo(() => ownerId && payload.clip.originRevisionId
    ? { ownerId, projectId: payload.clip.projectId, clipId } : null,
  [ownerId, payload.clip.originRevisionId, payload.clip.projectId, clipId])

  useEffect(() => {
    if (!timelineDraftScope) return
    let active = true
    void readTimelineDrafts(timelineDraftScope).then(files => {
      if (!active) return
      setUnsavedExports(current => [
        ...current,
        ...files.filter(file => !removedExports.current.has(file.requestKey) &&
          !current.some(item => item.file.requestKey === file.requestKey)).map(file => ({ file })),
      ])
    }).catch(() => {})
    return () => {
      active = false
      uploadAbort.current?.abort()
    }
  }, [timelineDraftScope])
  const [progress, setProgress] = useState(0)
  const [transitionDragActive, setTransitionDragActive] = useState(false)
  const transportRef = useRef<TimelineTransport | null>(null)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const primaryVideoRef = useRef<HTMLVideoElement | null>(null)
  const candidateAssetId = (payload.assets.find((asset) => asset.url === mediaUrl) ?? payload.assets[0]!).id
  const assetsRef = useRef(assets)
  assetsRef.current = assets

  const assetMetaKey = useMemo(
    () => [...BUILTIN_MEDIA, ...assets]
      .map((asset) =>
        `${asset.id}:${asset.mediaType}:${asset.duration}:${asset.width}:${asset.height}:${asset.hasAudio}`,
      )
      .sort()
      .join('|'),
    [assets],
  )

  const timelineContext = useMemo<TimelineContext>(() => {
    const all = [...BUILTIN_MEDIA, ...assetsRef.current]
    return {
      candidateDuration: payload.clip.durationSec,
      sourceId: payload.clip.id,
      candidateAssetId,
      assets: Object.fromEntries(all.map((asset) => [asset.id, {
        id: asset.id,
        mediaType: asset.mediaType,
        duration: asset.duration,
        width: asset.width,
        height: asset.height,
        hasAudio: asset.hasAudio,
      }])),
    }
    // Rebuild hanya saat metadata berubah (assetMetaKey), bukan tiap identitas array.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assetMetaKey, candidateAssetId, payload.clip.durationSec, payload.clip.id])
  const placedMedia = useMemo(()=>sceneMediaAssets(clipId,history.present.timeline.scenePlacements),[clipId,history.present.timeline.scenePlacements])
  const assetNames = useMemo(() => Object.fromEntries([
    ...BUILTIN_MEDIA.map((asset) => [asset.id, asset.name] as const),
    ...[...assets,...placedMedia].map((asset) => [asset.id, asset.name] as const),
  ]), [assets,placedMedia])
  const selectFirstClip = useCallback(() => {
    const primary = history.present.timeline.tracks.find(
      (track) => track.id === history.present.timeline.primaryTrackId,
    )
    const clip = primary?.clips[0]
    if (primary && clip) {
      setSelected({ kind: 'clip', trackId: primary.id, clipId: clip.id })
    }
  }, [history.present])
  const autosave = useEditorAutosave({
    clipId,
    ownerId,
    spec: history.present,
    initialRevision: payload.clip,
  })
  const [recoveryWorking, setRecoveryWorking] = useState(false)
  const [recoveryError, setRecoveryError] = useState<string | null>(null)
  const editingLocked = payload.manualEditing === false || recoveryWorking || Boolean(autosave.recovery && autosave.recovery !== 'review')
  const [returning, setReturning] = useState(false)
  const linkedAnalysis = Boolean(payload.clip.candidateId)

  async function returnToHistory() {
    if (returning || exportInProgress.current) return
    setReturning(true)
    try {
      if (!autosave.recovery) await autosave.flush()
      window.location.assign(linkedAnalysis ? '/projects/' + payload.clip.projectId + '#hasil-klip' : historyHref('editor'))
    } catch {
      // The autosave error stays visible in the editor.
    } finally {
      setReturning(false)
    }
  }

  function mediaTimelineUrl(mediaId: string, savedExport: boolean) {
    const source = savedExport ? 'exports' : 'revisions'
    return `/api/hyperframes/projects/${payload.clip.projectId}/${source}/${mediaId}/timeline`
  }

  async function loadSavedRevision() {
    const response = await fetch(`/api/clips/${clipId}`, { cache: 'no-store' })
    if (!response.ok) throw new Error('Timeline tersimpan belum dapat dimuat.')
    return await response.json() as ClipEditorPayload
  }

  async function openRecovery(review: boolean) {
    setRecoveryWorking(true)
    setRecoveryError(null)
    try {
      const next = await loadSavedRevision()
      const draftSpec = review ? autosave.draftSpec : undefined
      const nextAssets = new Map(next.assets.map(asset => [asset.id, asset]))
      if (draftSpec) {
        const draftIds = new Set(draftSpec.timeline.tracks.flatMap(track => track.clips.map(clip => clip.assetId)))
        for (const asset of [...assets, ...BUILTIN_MEDIA]) {
          if (draftIds.has(asset.id) && !nextAssets.has(asset.id)) nextAssets.set(asset.id, asset)
        }
        if ([...draftIds].some(id => !nextAssets.has(id) && !draftSpec.timeline.scenePlacements?.[id])) {
          const response = await fetch(`/api/projects/${next.clip.projectId}/assets`, { cache: 'no-store' })
          if (!response.ok) throw new Error('Media draf belum dapat dimuat.')
          const library = await response.json() as Pick<ClipEditorPayload, 'assets'>
          for (const asset of library.assets) {
            if (draftIds.has(asset.id) && !nextAssets.has(asset.id)) nextAssets.set(asset.id, asset)
          }
        }
        autosave.reviewDraft(next.clip)
      } else {
        autosave.acceptSaved(next.clip)
      }
      const shown = draftSpec ?? next.clip.editSpec
      setAssets([...nextAssets.values()])
      setGeneratedRevisions(next.generatedRevisions ?? [])
      setPlaying(false)
      setAuditionStyle(undefined)
      preAuditionPlayhead.current = null
      setSelected(null)
      setPlayhead(value => Math.min(value, shown.timeline.duration))
      historyDispatch({ type: 'reset', spec: shown })
    } catch (cause) {
      setRecoveryError(cause instanceof Error ? cause.message : 'Timeline gagal dimuat.')
    } finally {
      setRecoveryWorking(false)
    }
  }

  async function appendRevision(request: GeneratedMediaRequest) {
    setAppendPending(request)
    setAppendWorking(true)
    setAppendError(null)
    setAppendConflict(false)
    setPlaying(false)
    let saved = false
    try {
      const savedVersion = await autosave.flush()
      const expectedVersion = request.expectedVersion ?? savedVersion
      setAppendPending({ ...request, expectedVersion })
      saved = true
      const response = await fetch(mediaTimelineUrl(request.mediaId, request.savedExport), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clipId, requestKey: request.requestKey, expectedVersion }) })
      const next = await response.json()
      if (!response.ok) {
        setAppendConflict(response.status === 409 && next.error?.code === 'CLIP_EDIT_CONFLICT')
        throw new Error(next.error?.message ?? 'Versi belum ditambahkan.')
      }
      const result = next as ClipEditorPayload
      setAssets(result.assets)
      setGeneratedRevisions(result.generatedRevisions ?? [])
      autosave.acceptSaved(result.clip)
      historyDispatch({ type: result.clip.editVersion === expectedVersion + 1 ? 'push' : 'reset', spec: result.clip.editSpec })
      setAppendPending(null)
      showToast('Versi ditambahkan di akhir timeline.', 'success')
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Koneksi terputus. Coba lagi dengan permintaan yang sama.'
      if (saved) setAppendError(message)
      else { setAppendPending(null); setError(message) }
    }
    finally { setAppendWorking(false) }
  }

  async function reloadAfterAppend() {
    setAppendWorking(true)
    try {
      const next = await loadSavedRevision()
      setAssets(next.assets)
      setGeneratedRevisions(next.generatedRevisions ?? [])
      autosave.acceptSaved(next.clip)
      historyDispatch({ type: 'reset', spec: next.clip.editSpec })
      setAppendPending(null)
    } catch (cause) { setAppendError(cause instanceof Error ? cause.message : 'Timeline gagal dimuat.') }
    finally { setAppendWorking(false) }
  }

  async function openRevisionTimeline(mediaId: string, savedExport: boolean) {
    try {
      await autosave.flush()
      const response = await fetch(mediaTimelineUrl(mediaId, savedExport), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      const next = await response.json()
      if (!response.ok) throw new Error(next.error?.message ?? 'Timeline gagal dibuka.')
      window.location.assign(`/clips/${next.clipId}`)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Timeline gagal dibuka.') }
  }

  const typing = useRef<{key:string; spec:typeof history.present} | null>(null)
  const dispatchCommand = useCallback(
    (command: TimelineCommand, session?: string) => {
      if (editingLocked) return false
      const next = applyTimelineCommand(
        history.present,
        command,
        timelineContext,
      )
      if (next === history.present) return false
      const continueEdit = Boolean(session && typing.current?.key===session && typing.current.spec===history.present)
      typing.current = session ? {key:session,spec:next} : null
      historyDispatch({ type: 'push', spec: next, continueEdit })
      if (
        (command.type === 'deleteClip' || command.type === 'deleteTrack') &&
        (selected?.kind === 'track' || selected?.kind === 'clip') &&
        command.trackId === selected.trackId
      ) {
        setSelected(null)
      } else if (
        selected?.kind === 'transition' &&
        !next.timeline.transitions.some(
          (transition) => transition.id === selected.transitionId,
        )
      ) {
        setSelected(null)
      }
      return true
    },
    [editingLocked, history.present, selected, timelineContext],
  )

  const sceneEditor = useScenePlacementEditor({
    clipId,
    spec: history.present,
    assets,
    context: timelineContext,
    time: playhead,
    locked: editingLocked,
    select: setSelected,
    seek: setPlayhead,
    pause: () => setPlaying(false),
    commit: dispatchCommand,
    endEdit: () => { typing.current = null },
    report: setError,
  })
  const previewScenes = useMemo(
    () => sceneMediaAssets(clipId, sceneEditor.previewSpec.timeline.scenePlacements),
    [clipId, sceneEditor.previewSpec.timeline.scenePlacements],
  )

  function insertTimelineLayer(command: ClipLayerCommand) {
    if (!dispatchCommand(command)) return false
    if (command.type === 'insertAsset') {
      const builtIn = getBuiltInAsset(command.assetId)
      if (builtIn) setAssets(current => current.some(asset => asset.id === builtIn.id) ? current : [...current, builtIn])
    }
    sceneEditor.cancel()
    setSelected({ kind: 'clip', trackId: command.trackId, clipId: command.clipId })
    setPlaying(false)
    return true
  }

  function insertScene(pin: ScenePin, name: string) {
    const timeline = history.present.timeline
    const trackId = 'media-visuals'
    const audioTrackId = 'media-audio'
    if (editingLocked || timeline.tracks.some(track => (track.id === trackId || track.id === audioTrackId) && track.locked)) {
      throw Error('Unlock the media tracks before adding a scene.')
    }
    if (timeline.duration - playhead < 1 / 30) throw Error('Place the playhead before the end of the cut.')
    const id = crypto.randomUUID()
    const occurrenceId = 'clip:' + id
    dispatchCommand({
      type: 'insertScenePlacement',
      placementId: 'scene:' + id,
      placement: { sourceId: pin.sourceId, document: pin.document },
      inFrame: pin.inFrame,
      outFrame: pin.outFrame,
      trackId,
      trackName: 'Media visual',
      clipId: occurrenceId,
      timelineStart: playhead,
      initialTransform: { x: 0, y: 0, width: 1, height: 1 },
      linkGroupId: 'link:' + id,
      linkedAudio: { trackId: audioTrackId, trackName: 'Media audio', clipId: occurrenceId + ':audio' },
    })
    sceneEditor.cancel()
    setSelected({ kind: 'clip', trackId, clipId: occurrenceId })
    setPlaying(false)
    showToast(name)
  }

  const frameRate = history.present.output.frameRate
  const timelineDuration = history.present.timeline.duration
  const shortcuts = useMemo(() => ({
    onTogglePlay: () => setPlaying((value) => !value),
    onSplit: () => transportRef.current?.split(),
    onDeleteSelected: () => transportRef.current?.remove(),
    onUndo: () => historyDispatch({ type: 'undo' }),
    onRedo: () => historyDispatch({ type: 'redo' }),
    onStepFrame: (direction: -1 | 1, coarse: boolean) =>
      setPlayhead((value) => Math.min(
        Math.max(value + direction * (coarse ? 1 : 1 / frameRate), 0),
        timelineDuration,
      )),
    onJumpToStart: () => setPlayhead(0),
    onJumpToEnd: () => setPlayhead(timelineDuration),
    onShowShortcuts: () => setShortcutsOpen(true),
  }), [frameRate, timelineDuration])
  useGlobalShortcuts(shortcuts, !appendPending && !editingLocked)

  const insertAsset = useCallback((
    assetId: string,
    placement: { timelineStart?: number; transform?: VisualTransform } = {},
  ) => {
    const builtIn = getBuiltInAsset(assetId)
    const asset = assets.find((item) => item.id === assetId) ?? builtIn
    if (!asset || asset.status !== 'ready') {
      showToast('Media belum siap dipakai. Tunggu proses pengecekan selesai.', 'warning')
      return
    }
    const id = globalThis.crypto.randomUUID()
    const visual = asset.mediaType !== 'audio'
    const trackId = visual ? 'media-visuals' : 'media-audio'
    const clipId = `clip:${id}`
    if (builtIn && !assets.some((item) => item.id === builtIn.id)) {
      setAssets((current) => [...current, builtIn])
    }
    const initialTransform = placement.transform ?? builtIn?.defaultTransform
    dispatchCommand({
      type: 'insertAsset',
      assetId,
      trackId,
      trackName: visual ? 'Media visual' : 'Media audio',
      clipId,
      timelineStart: placement.timelineStart ?? playhead,
      ...(visual && initialTransform
        ? { initialTransform }
        : {}),
      ...(asset.mediaType === 'video' && asset.hasAudio
        ? {
            linkGroupId: `link:${id}`,
            linkedAudio: {
              trackId: 'media-audio',
              trackName: 'Media audio',
              clipId: `clip:${globalThis.crypto.randomUUID()}:audio`,
            },
          }
        : {}),
    })
    setSelected({ kind: 'clip', trackId, clipId })
    setPlaying(false)
  }, [assets, dispatchCommand, playhead, showToast])

  const canvasSelection = useMemo<CanvasSelection | null>(() => {
    if (selected?.kind !== 'clip') {
      return history.present.captions.enabled
        ? {
            kind: 'caption',
            positionX: history.present.captions.positionX,
            positionY: history.present.captions.positionY,
          }
        : null
    }
    const track = history.present.timeline.tracks.find(
      (item) => item.id === selected.trackId,
    )
    const clip = track?.clips.find((item) => item.id === selected.clipId)
    if (
      track?.type === 'video' &&
      (track.id !== history.present.timeline.primaryTrackId || clip?.fit === 'contain') &&
      clip?.transform
    ) {
      const asset = [...assets,...placedMedia].find((item) => item.id === clip.assetId)
      return {
        kind: 'asset',
        trackId: track.id,
        clipId: clip.id,
        transform: clip.transform,
        aspectRatio:
          asset?.width && asset.height ? asset.width / asset.height : 1,
      }
    }
    return history.present.captions.enabled
      ? {
          kind: 'caption',
          positionX: history.present.captions.positionX,
          positionY: history.present.captions.positionY,
        }
      : null
  }, [assets, placedMedia, history.present, selected])

  const commitCanvasSelection = useCallback((commit: CanvasSelectionCommit) => {
    if (commit.kind === 'caption') {
      dispatchCommand({
        type: 'updateCaptions',
        captions: {
          positionX: commit.positionX,
          positionY: commit.positionY,
        },
      })
      return
    }
    dispatchCommand({
      type: 'updateVisualTransform',
      trackId: commit.trackId,
      clipId: commit.clipId,
      transform: commit.transform,
    })
  }, [dispatchCommand])

  async function autoFocus(): Promise<void> {
    const video = primaryVideoRef.current
    if (!video) {
      showToast('Preview belum siap. Coba lagi setelah frame video muncul.', 'warning')
      return
    }
    showToast('Mendeteksi wajah di frame aktif…', 'info')
    try {
      const focusX = await detectFaceFocusX(video)
      if (focusX === null) {
        showToast('Wajah tidak ditemukan. Geser fokus secara manual.', 'warning')
        return
      }
      dispatchCommand({ type: 'updateCrop', crop: { focusX } })
      showToast('Fokus crop mengikuti wajah terbesar di frame ini.', 'success')
    } catch {
      showToast('Auto-focus tidak tersedia. Slider manual tetap bisa dipakai.', 'warning')
    }
  }

  async function markRenderStatus(
    renderStatus: ClipEditorPayload['clip']['renderStatus'],
  ): Promise<void> {
    const response = await fetch(`/api/clips/${clipId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ renderStatus }),
    })
    if (!response.ok) throw new Error('Status ekspor gagal disimpan.')
  }

  async function removeTimelineExport(requestKey: string) {
    if (timelineDraftScope) await deleteTimelineDraft(timelineDraftScope, requestKey)
    removedExports.current.add(requestKey)
    setUnsavedExports(current => current.filter(item => item.file.requestKey !== requestKey))
  }

  async function discardTimelineExport(requestKey: string) {
    try { await removeTimelineExport(requestKey) }
    catch { showToast('Salinan lokal belum bisa dihapus.', 'warning') }
  }

  async function uploadTimelineExport(file: EncodedTimelineExport, keepLocalCopy = false) {
    const operation = new AbortController()
    uploadAbort.current = operation
    setExportPhase('uploading')
    setProgress(0)
    try {
      if (keepLocalCopy && timelineDraftScope) {
        await storeTimelineDraft(timelineDraftScope, file).catch(() => {
          if (!operation.signal.aborted) showToast('Penyimpanan lokal tidak tersedia untuk MP4 ini.', 'warning')
        })
      }
      await saveEncodedTimeline(payload.clip.projectId, clipId, file, setProgress, operation.signal)
      removedExports.current.add(file.requestKey)
      setUnsavedExports(current => current.filter(item => item.file.requestKey !== file.requestKey))
      if (timelineDraftScope) await deleteTimelineDraft(timelineDraftScope, file.requestKey).catch(() => {})
      showToast('MP4 tersimpan di Riwayat, bagian Video Tersimpan.', 'success')
      void refreshGeneratedMedia()
    } catch (cause) {
      if (operation.signal.aborted) return
      const error = cause instanceof Error ? cause.message : 'Video gagal disimpan.'
      setUnsavedExports(current => [...current.filter(item => item.file.requestKey !== file.requestKey), { file, error }])
    } finally {
      uploadAbort.current = null
    }
  }

  async function retryTimelineExport(file: EncodedTimelineExport) {
    if (exportInProgress.current) return
    exportInProgress.current = true
    try { await uploadTimelineExport(file) }
    finally { exportInProgress.current = false; setExportPhase(null) }
  }

  async function runExport(): Promise<void> {
    if (exportPaused || exportInProgress.current || auditionStyle !== undefined || autosave.recovery) return
    if (payload.segment.status !== 'ready' || payload.segment.isFixture || !mediaUrl) {
      setError(
        payload.segment.errorCode === 'SOURCE_FIXTURE'
          ? 'Media asli tidak tersedia. Fixture lokal tidak dapat diekspor sebagai video asli.'
          : 'Potongan video belum siap diekspor.',
      )
      return
    }
    const snapshot = history.present
    const generated = Boolean(payload.clip.originRevisionId)
    const requestKey = generated ? crypto.randomUUID() : ''
    exportInProgress.current = true
    setExportPhase('encoding')
    setProgress(0)
    setError(null)
    let statusStarted = false
    try {
      if (!generated) {
        await autosave.flush()
        statusStarted = true
        await markRenderStatus('rendering')
      }
      await exportClipMp4({
        assets: [...assets,...placedMedia].map((asset) =>
          asset.id === candidateAssetId ? { ...asset, url: mediaUrl } : asset,
        ),
        spec: snapshot,
        words: payload.words,
        title: payload.clip.title,
        onProgress: setProgress,
        onFile: generated ? (blob, filename) => uploadTimelineExport({ blob, filename, snapshot, requestKey }, true) : undefined,
      })
      if (!generated) {
        await markRenderStatus('done')
        showToast('MP4 sudah diunduh ke perangkat ini.', 'success')
      }
    } catch (cause) {
      if (statusStarted) await markRenderStatus('failed').catch(() => undefined)
      setError(cause instanceof Error ? cause.message : 'Ekspor gagal.')
    } finally {
      exportInProgress.current = false
      setExportPhase(null)
    }
  }

  const support = browserExportSupport(history.present)
  const auditioning = auditionStyle !== undefined
  const styleSuggestion = payload.clip.styleSuggestion

  function previewClipStyle(style: ClipStyle | null) {
    if (preAuditionPlayhead.current === null) {
      preAuditionPlayhead.current = playhead
      setPlaying(false)
      setPlayhead(0)
    }
    setAuditionStyle(style)
  }

  function cancelClipStylePreview() {
    const previous = preAuditionPlayhead.current
    if (previous !== null) {
      setPlaying(false)
      setPlayhead(Math.min(previous, history.present.timeline.duration))
    }
    preAuditionPlayhead.current = null
    setAuditionStyle(undefined)
  }

  function applyClipStyle(style: ClipStyle | null) {
    preAuditionPlayhead.current = null
    setAuditionStyle(undefined)
    dispatchCommand({ type: 'setClipStyle', style })
  }
  // Memoize supaya TimelinePreview tidak membuat ulang controller tiap kali
  // playhead berubah; tanpa ini identitas array berubah setiap render.
  const uploadedAssets = useMemo(
    () => assets.filter((asset) => asset.id !== candidateAssetId && !generatedIds.has(asset.id) && !asset.id.startsWith('builtin:')),
    [assets, candidateAssetId, generatedIds],
  )
  const previewAssetsKey = useMemo(
    () => assets.map((asset) => `${asset.id}:${asset.url}`).sort().join('|'),
    [assets],
  )
  const previewAssets = useMemo(
    () => [...assetsRef.current,...previewScenes].map((asset) =>
      asset.id === candidateAssetId ? { ...asset, url: mediaUrl } : asset,
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed oleh previewAssetsKey + mediaUrl.
    [previewAssetsKey, mediaUrl, candidateAssetId, previewScenes],
  )
  const expiringAssets = useMemo(() => uploadedAssets.filter((asset) => asset.expiresSoon), [uploadedAssets])
  const expiredAssets = useMemo(() => uploadedAssets.filter((asset) => asset.status === 'expired'), [uploadedAssets])
  const currentExpiredMediaError = expiredAssets.length > 0
    ? `Media kedaluwarsa: ${expiredAssets.map((asset) => asset.name).join(', ')}. Gunakan Ganti di Media Library untuk memulihkan clip terkait.`
    : null
  const expiringSeenRef = useRef(false)
  useEffect(() => {
    if (expiringAssets.length === 0) {
      expiringSeenRef.current = false
      return
    }
    if (expiringSeenRef.current) return
    expiringSeenRef.current = true
    showToast(
      `${expiringAssets.map((asset) => asset.name).join(', ')} akan dihapus kurang dari 1 hari kalau project tidak dipakai.`,
      'warning',
    )
  }, [expiringAssets, showToast])
  useEffect(() => {
    setExpiredMediaError(currentExpiredMediaError)
  }, [currentExpiredMediaError])
  const visibleError = error ?? expiredMediaError ?? (autosave.recovery ? null : autosave.error)
  const showGeneralControls = !selected || selected.kind === 'track' || selected.kind === 'clip'
  const selectedTrack = selected?.kind === 'track' || selected?.kind === 'clip'
    ? history.present.timeline.tracks.find(track => track.id === selected.trackId) : undefined
  const inspector = (
    <div className="divide-y divide-border">
      {selected?.kind==='clip' && sceneEditor.canOpen(selected) && !sceneEditor.isOpen && <Button type="button" disabled={sceneEditor.loading}
        onClick={()=>void sceneEditor.enter(selected)}>{sceneEditor.loading?'Opening scene…':'Edit scene'}</Button>}
      <LayerInspector
        spec={history.present}
        selected={selected}
        onCommand={dispatchCommand}
        assetNames={assetNames}
        readOnly={editingLocked}
        onSelectFirstClip={selectFirstClip}
      />
      {showGeneralControls && (!selectedTrack || selectedTrack.id === history.present.timeline.primaryTrackId) ? <div className="p-4">
        <CropControls
          spec={history.present}
          onCommand={dispatchCommand}
          onAutoFocus={() => void autoFocus()}
          reframeSuggestion={reframeSuggestion}
          trackingPending={trackingPending}
        />
      </div> : null}
      {showGeneralControls && (!selectedTrack || selectedTrack.type === 'caption') && !payload.clip.originRevisionId ? <div className="p-4">
        <CaptionControls spec={history.present} onCommand={dispatchCommand} />
      </div> : null}
    </div>
  )

  if (appendPending) return <section role={appendWorking ? 'status' : 'alert'} aria-busy={appendWorking} className="mx-auto max-w-lg space-y-4 rounded-lg border border-border bg-surface p-6">
    <h2 className="text-lg font-bold">Tambahkan versi ke timeline</h2>
    <p>{appendWorking ? 'Menyimpan edit dan menambahkan video.' : appendError}</p>
    {!appendWorking && <div className="flex flex-wrap gap-3">
      {!appendConflict && <Button className="min-h-11" onClick={() => void appendRevision(appendPending)}>Coba lagi</Button>}
      <Button className="min-h-11" variant="secondary" onClick={() => void reloadAfterAppend()}>Muat timeline tersimpan</Button>
    </div>}
  </section>

  return (
    <>
      <ShortcutHelpDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
      <EditorWorkspace
        promptPanel={promptPanel}
        header={
          <EditorHeader
            title={payload.clip.title}
            duration={history.present.timeline.duration}
            timingPrecision={payload.clip.timingPrecision}
            saveStatus={autosave.status}
            onRetry={() => void autosave.retry().catch(() => undefined)}
            exporting={exportPhase !== null}
            uploading={exportPhase === 'uploading'}
            exportProgress={progress}
            exportSupported={support.supported}
            exportReason={support.reason}
            exportBlockedReason={exportPaused ? 'Ekspor sedang dijeda.' : autosave.recovery
              ? 'Selesaikan pemulihan draf sebelum mengekspor.' : auditioning ? 'Terapkan atau batalkan pratinjau gaya.' : undefined}
            onExport={() => void runExport()}
            generated={Boolean(payload.clip.originRevisionId)}
            returnAction={{
              label: returning ? 'Menyimpan edit…' : linkedAnalysis ? 'Kembali ke hasil' : 'Kembali ke Riwayat',
              disabled: returning || exportPhase !== null,
              run: () => void returnToHistory(),
            }}
          />
        }
        preview={
          <div data-clip-preview-stack className="relative">
            {autosave.recovery && <section aria-label="Pemulihan draf" aria-busy={recoveryWorking} className="space-y-2 border-b border-border bg-surface p-3 text-sm">
              <p role="status" className="font-bold">
                {autosave.recovery === 'conflict' ? 'Versi klip sudah berubah' : autosave.recovery === 'review' ? 'Meninjau draf lokal' : 'Draf lokal tersedia'}
              </p>
              <p>{autosave.recovery === 'review'
                ? 'Terapkan draf untuk mengganti edit tersimpan. Membuka versi tersimpan akan membuang draf ini.'
                : 'Tinjau perubahan yang belum tersimpan atau buka versi tersimpan untuk membuang draf ini.'}</p>
              {recoveryError && <p role="alert" className="text-danger">{recoveryError}</p>}
              <div className="flex flex-wrap gap-2">
                {autosave.recovery === 'review'
                  ? <Button type="button" disabled={recoveryWorking} onClick={() => void autosave.applyDraft().catch(() => undefined)}>Terapkan draf</Button>
                  : <Button type="button" disabled={recoveryWorking} onClick={() => void openRecovery(true)}>Tinjau draf lokal</Button>}
                <Button type="button" variant="secondary" disabled={recoveryWorking} onClick={() => void openRecovery(false)}>Buka versi tersimpan</Button>
              </div>
            </section>}
            {unsavedExports.map(({ file, error: uploadError }) => <section key={file.requestKey} className="space-y-2 border-b border-border bg-surface p-3 text-sm">
              <p role={uploadError ? 'alert' : 'status'}>{file.filename} · {uploadError ?? 'Siap dilanjutkan.'}</p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="secondary" disabled={!!exportPhase} onClick={() => void retryTimelineExport(file)}>Lanjutkan simpan</Button>
                <Button type="button" variant="ghost" onClick={() => downloadEncodedTimeline(file)}>Unduh MP4</Button>
                <Button type="button" variant="ghost" disabled={!!exportPhase} onClick={() => void discardTimelineExport(file.requestKey)}>Hapus salinan lokal</Button>
              </div>
            </section>)}
            <TimelinePreview
              spec={sceneEditor.previewSpec}
              sceneSelection={sceneEditor.interaction && sceneEditor.clip && sceneEditor.track ? {interaction:sceneEditor.interaction,clip:sceneEditor.clip,primary:sceneEditor.track.id===history.present.timeline.primaryTrackId} : undefined}
              sceneOverride={sceneEditor.override}
              assets={previewAssets}
              words={payload.words}
              playhead={playhead}
              playing={playing}
              auditionStyle={auditionStyle}
              onPlayheadChange={setPlayhead}
              onPlayingChange={setPlaying}
              onPrimaryVideoChange={(video) => {
                primaryVideoRef.current = video
              }}
              canvasSelection={sceneEditor.isOpen ? null : canvasSelection}
              onCanvasCommit={commitCanvasSelection}
              onAssetDrop={insertAsset}
              errorBanner={visibleError ? (
                <div
                  role="alert"
                  className="flex items-center justify-between gap-3 rounded-lg border border-danger/60 bg-danger/10 p-3 text-sm"
                >
                  <span>{visibleError}</span>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label="Tutup pesan galat"
                    onClick={() => {
                      if (error) setError(null)
                      else setExpiredMediaError(null)
                    }}
                  >
                    ×
                  </Button>
                </div>
              ) : null}
            />
            {styleSuggestion && (
              <ClipStylePanel
                suggestion={styleSuggestion}
                applied={history.present.clipStyle}
                duration={history.present.timeline.duration}
                auditioning={auditioning}
                disabled={exportPhase !== null}
                onPreview={previewClipStyle}
                onCancel={cancelClipStylePreview}
                onApply={applyClipStyle}
              />
            )}
            <EditorToasts toasts={toasts} onDismiss={dismissToast} />
          </div>
        }
        mediaLibrary={
          <div>
          {payload.clip.originRevisionId && <GeneratedMedia projectId={payload.clip.projectId} originRevisionId={payload.clip.originRevisionId} layeredOrigin={payload.clip.layeredOrigin} revisions={generatedRevisions}
            onAppend={(mediaId, savedExport) => void appendRevision({ mediaId, savedExport, requestKey: crypto.randomUUID() })}
            onOpen={(mediaId, savedExport) => void openRevisionTimeline(mediaId, savedExport)} />}
          <SceneSourcePicker clipId={clipId} disabled={editingLocked} onInsert={insertScene} />
          <MediaLibrary
            projectId={payload.clip.projectId}
            assets={uploadedAssets}
            builtIns={BUILTIN_MEDIA}
            playhead={playhead}
            onAssetsChange={(next) => setAssets((current) => [
              ...current.filter((asset) =>
                asset.id === candidateAssetId || generatedIds.has(asset.id) || asset.id.startsWith('builtin:'),
              ),
              ...next,
            ])}
            onInsert={(asset, placement) => insertAsset(asset.id, placement)}
            onReplace={(fromAssetId, toAssetId) => dispatchCommand({
              type: 'replaceAsset',
              fromAssetId,
              toAssetId,
            })}
            selectedTransitionJoint={selected?.kind === 'joint' ? selected.joint : null}
            onTransitionDragStateChange={setTransitionDragActive}
            onAddTransition={(type, duration, joint) => {
              const id = globalThis.crypto.randomUUID()
              dispatchCommand({
                type: 'addTransition',
                transition: {
                  id,
                  type,
                  duration: Math.min(duration, joint.maxDuration),
                  target: {
                    kind: 'between-clips',
                    trackId: joint.trackId,
                    fromClipId: joint.fromClipId,
                    toClipId: joint.toClipId,
                  },
                },
              })
              setSelected({ kind: 'transition', transitionId: id })
            }}
          />
          </div>
        }
        inspector={sceneEditor.inspector ?? inspector}
        timeline={
          <TimelineEditor
            onEditScene={(trackId,clipId)=>void sceneEditor.enter({trackId,clipId})} sceneRows={sceneEditor.rows}
            spec={history.present}
            layerActions={<ClipTimelineLayerActions spec={history.present} playhead={playhead} assets={assets}
              disabled={editingLocked} onInsert={insertTimelineLayer} />}
            assetNames={assetNames}
            readOnly={editingLocked}
            candidateDuration={payload.clip.durationSec}
            playhead={playhead}
            selected={selected}
            onPlayheadChange={time => { setPlaying(false); setPlayhead(time) }}
            onSelectionChange={next=>{
              if (next?.kind!=='clip' || next.clipId!==sceneEditor.clip?.id) sceneEditor.cancel()
              setSelected(next)
            }}
            onCommand={dispatchCommand}
            canUndo={!editingLocked && history.past.length > 0}
            canRedo={!editingLocked && history.future.length > 0}
            onUndo={() => historyDispatch({ type: 'undo' })}
            onRedo={() => historyDispatch({ type: 'redo' })}
            playing={playing}
            onTogglePlay={() => setPlaying((value) => !value)}
            onAssetDrop={insertAsset}
            transitionDragActive={transitionDragActive}
            onShowShortcuts={() => setShortcutsOpen(true)}
            transportRef={transportRef}
          />
        }
      />

      {visibleError && (
        <div role="alert" className="sr-only">
          {visibleError}
        </div>
      )}
    </>
  )
}
