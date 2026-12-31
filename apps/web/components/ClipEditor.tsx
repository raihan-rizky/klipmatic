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
  clipKeyTime,
  mapWordsToTimeline,
  normalizedCutRanges,
  recommendClipStyle,
  sampleClipTransform,
  timeAfterCuts,
  timelineAssetDuration,
  type ClipStyle,
  type ClipVideoLookId,
  type TimelineCommand,
  type TimelineContext,
  type EditSpecV3,
  type TimeRange,
  type VisualTransform,
} from '@klipmatic/engine'
import { StatePanel } from '@/components/StatePanel'
import { Button } from '@/components/ui/button'
import { CaptionControls } from '@/components/editor/CaptionControls'
import { ClipAnalysisPanel, clipTranscriptRows } from '@/components/editor/ClipAnalysisPanel'
import { AssetInspector } from '@/components/editor/AssetInspector'
import { PauseReviewPanel } from '@/components/editor/PauseReviewPanel'
import { usePauseReview } from '@/components/editor/usePauseReview'
import { ClipStylePanel } from '@/components/editor/ClipStylePanel'
import { ClipTimelineLayerActions } from '@/components/editor/ClipTimelineLayerActions'
import { CropControls } from '@/components/editor/CropControls'
import { EditorHeader } from '@/components/editor/EditorHeader'
import { EditorToasts } from '@/components/editor/EditorToasts'
import { EditorWorkspace } from '@/components/editor/EditorWorkspace'
import workspace from '@/components/editor/clipWorkspace.module.css'
import {
  createEditorHistory,
  editorHistoryReducer,
} from '@/components/editor/editorHistory'
import { editorViewState } from '@/components/editor/editorViewState'
import { LayerInspector } from '@/components/editor/LayerInspector'
import { TrackOrderControls } from '@/components/editor/TrackOrderControls'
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
import { CLIP_LAYER_TRACK_PREFIX, createClipLayerCommand, type ClipLayerCommand } from '@/lib/clipTimelineLayers'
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
      exportPaused={exportMode === 'paused'} generationEnabled={generationEnabled}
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
  generationEnabled,
  promptPanel,
}: {
  clipId: string
  ownerId?: string
  payload: ClipEditorPayload
  mediaUrl: string
  exportPaused: boolean
  generationEnabled: boolean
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
  const [inspectorTab, setInspectorTab] = useState<'layer' | 'caption' | 'style'>('layer')
  const [positioningScene, setPositioningScene] = useState<string | null>(null)
  const [playing, setPlaying] = useState(false)
  const [rangePreview, setRangePreview] = useState<{ end: number; spec: EditSpecV3 } | null>(null)
  useEffect(() => { if (!playing) setRangePreview(null) }, [playing])
  function seekPaused(time: number) {
    setRangePreview(null)
    setPlaying(false)
    setPlayhead(time)
  }
  function auditionRange(range: TimeRange) {
    setRangePreview({ end: range.end, spec: history.present })
    setPlayhead(range.start)
    setPlaying(true)
  }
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
  const [primaryVideo, setPrimaryVideo] = useState<HTMLVideoElement | null>(null)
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
  function sourceDuration(assetId: string) {
    return history.present.timeline.scenePlacements?.[assetId]?.document.output.duration
      ?? timelineAssetDuration(timelineContext.assets[assetId], timelineContext.candidateDuration)
  }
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
      if (command.type === 'removeTimeRanges') {
        const cuts = normalizedCutRanges(command.ranges, history.present.timeline.duration, history.present.output.frameRate)
        setPlaying(false)
        setRangePreview(null)
        setPlayhead(time => Math.min(next.timeline.duration, timeAfterCuts(time, cuts)))
        if (selected?.kind === 'clip' && !next.timeline.tracks.some(track => track.clips.some(clip => clip.id === selected.clipId))) {
          setSelected(null)
        }
      }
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
    select: value => { setInspectorTab('layer'); setSelected(value) },
    seek: setPlayhead,
    pause: () => setPlaying(false),
    commit: dispatchCommand,
    endEdit: () => { typing.current = null },
    report: setError,
  })

  function cutRanges(ranges: TimeRange[]) {
    if (editingLocked) return false
    const spec = history.present
    const cuts = normalizedCutRanges(ranges, spec.timeline.duration, spec.output.frameRate)
    if (!cuts.length) return false
    const locked = spec.timeline.tracks.find(track => track.locked && track.clips.some(clip =>
      clip.timelineStart + clip.sourceOut - clip.sourceIn > cuts[0]!.start + 1e-8))
    if (locked) {
      showToast('Buka kunci track ' + locked.name + ' untuk memotong bagian ini.', 'warning')
      return false
    }
    if (!dispatchCommand({ type: 'removeTimeRanges', ranges: cuts })) {
      showToast('Potongan harus menyisakan video utama dan muat dalam batas klip per track.', 'warning')
      return false
    }
    const seconds = cuts.reduce((sum, range) => sum + range.end - range.start, 0)
    showToast(seconds.toFixed(2) + ' dtk dipotong.', 'success')
    return true
  }
  const previewScenes = useMemo(
    () => sceneMediaAssets(clipId, sceneEditor.previewSpec.timeline.scenePlacements),
    [clipId, sceneEditor.previewSpec.timeline.scenePlacements],
  )

  function insertTimelineLayer(command: ClipLayerCommand, focus = true) {
    if (!dispatchCommand(command)) return false
    if (command.type === 'insertAsset') {
      const builtIn = getBuiltInAsset(command.assetId)
      if (builtIn) setAssets(current => current.some(asset => asset.id === builtIn.id) ? current : [...current, builtIn])
    }
    if (!focus) {
      showToast('Layer dari prompt ditambahkan ke timeline.', 'success')
      return true
    }
    const spot = { trackId: command.trackId, clipId: command.clipId }
    if (command.type === 'insertScenePlacement') sceneEditor.openPlaced(spot, command.placement.document)
    else sceneEditor.cancel()
    setInspectorTab('layer')
    setSelected({ kind: 'clip', ...spot })
    setPlayhead(command.timelineStart)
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
    setInspectorTab('layer')
    setSelected({ kind: 'clip', trackId, clipId: occurrenceId })
    setPlaying(false)
    showToast(name)
  }

  const frameRate = history.present.output.frameRate
  const timelineDuration = history.present.timeline.duration
  const shortcuts = useMemo(() => ({
    onTogglePlay: () => setPlaying((value) => !value),
    onSplit: () => transportRef.current?.split(),
    onMarker: () => transportRef.current?.marker?.(),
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
    setInspectorTab('layer')
    setPlaying(false)
  }, [assets, dispatchCommand, playhead, showToast])

  const captionTracks = history.present.timeline.tracks.filter(track => track.type === 'caption')
  const captionLocked = captionTracks.length > 0 && captionTracks.every(track => track.locked)
  const canvasSelection = useMemo<CanvasSelection | null>(() => {
    if (editingLocked || playing || inspectorTab === 'style') return null
    if (inspectorTab === 'caption') {
      return history.present.captions.enabled && !captionLocked && payload.words.length > 0 ? {
        kind: 'caption',
        positionX: history.present.captions.positionX,
        positionY: history.present.captions.positionY,
      } : null
    }
    if (selected?.kind !== 'clip' && selected?.kind !== 'track') return null
    const track = history.present.timeline.tracks.find(
      (item) => item.id === selected.trackId,
    )
    const clip = selected.kind === 'clip'
      ? track?.clips.find(item => item.id === selected.clipId)
      : track?.clips.length === 1 ? track.clips[0] : undefined
    if (
      track?.type === 'video' &&
      !track.locked && !track.hidden && clip?.transform &&
      playhead >= clip.timelineStart && playhead < clip.timelineStart + clip.sourceOut - clip.sourceIn
    ) {
      const asset = [...assets,...placedMedia].find((item) => item.id === clip.assetId)
      return {
        kind: 'asset',
        trackId: track.id,
        clipId: clip.id,
        transform: track.id === history.present.timeline.primaryTrackId && !clip.fit
          ? { x: 0, y: 0, width: 1, height: 1 } : sampleClipTransform(clip, clip.sourceIn + playhead - clip.timelineStart)!,
        aspectRatio:
          clip.mask === 'circle' ? 1 : track.id === history.present.timeline.primaryTrackId && clip.fit !== 'contain'
            ? history.present.output.width / history.present.output.height
            : asset?.width && asset.height ? asset.width / asset.height : 1,
      }
    }
    return null
  }, [assets, placedMedia, captionLocked, editingLocked, history.present, inspectorTab, payload.words.length, playing, playhead, selected])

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
    const clip = history.present.timeline.tracks.find(track => track.id === commit.trackId)?.clips.find(item => item.id === commit.clipId)
    dispatchCommand({
      type: 'updateVisualTransform',
      trackId: commit.trackId,
      clipId: commit.clipId,
      transform: commit.transform,
      ...(clip?.keyframes?.length ? { sourceTime: clipKeyTime(clip, playhead, frameRate) } : {}),
    })
  }, [dispatchCommand, frameRate, history.present, playhead])

  async function autoFocus(): Promise<void> {
    const video = primaryVideo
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
  const styleSuggestion = payload.clip.styleSuggestion ?? (payload.clip.originRevisionId ? undefined : {
    presetId: recommendClipStyle(payload.clip.title, payload.analysis?.hook ?? ''),
    hook: payload.analysis?.hook ?? '',
  })

  function insertLookGraphic(lookId: ClipVideoLookId) {
    const spec = history.present
    const rows = clipTranscriptRows(spec, spec.captions.transcript ?? payload.words)
    const row = rows.find(item => item.start <= playhead && item.end > playhead)
    try {
      insertTimelineLayer(createClipLayerCommand(spec, playhead, {
        kind: 'look-graphic', lookId, text: row?.text || payload.clip.title,
      }, crypto.randomUUID()))
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : 'Kartu belum bisa disisipkan.', 'warning')
    }
  }

  function previewClipStyle(style: ClipStyle | null) {
    if (preAuditionPlayhead.current === null) {
      preAuditionPlayhead.current = playhead
      setPlaying(false)
      if (!style?.lookId) {
        const words = mapWordsToTimeline(payload.words, history.present)
        const word = words.find(word => word.start <= playhead && playhead < word.end) ?? words[0]
        setPlayhead(word ? word.start + (word.end - word.start) * 0.45 : 0)
      } else if (playhead >= history.present.timeline.duration) setPlayhead(0)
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
  const pauseReview = usePauseReview(history.present, previewAssets)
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
  const positioningPlacement = !!sceneEditor.clip && positioningScene === sceneEditor.clip.id && !sceneEditor.timeline.childSelected
  const layerInspector = sceneEditor.inspector && sceneEditor.track ? <>
    <div className={workspace.sceneOrder}>
      <TrackOrderControls tracks={history.present.timeline.tracks} track={sceneEditor.track}
        locked={editingLocked} onCommand={dispatchCommand} />
    </div>
    {sceneEditor.clip && <details className={workspace.scenePlacementControls} key={sceneEditor.clip.id} open={positioningPlacement}
      onToggle={event => {
        if (event.currentTarget.open) sceneEditor.selectParent()
        setPositioningScene(event.currentTarget.open ? sceneEditor.clip!.id : null)
      }}>
      <summary>Posisi adegan dan keyframe</summary>
      <fieldset disabled={editingLocked || sceneEditor.track.locked}>
        <AssetInspector clip={sceneEditor.clip} trackId={sceneEditor.track.id} onCommand={dispatchCommand}
          playhead={playhead} onSeek={seekPaused} frameRate={frameRate} output={history.present.output}
          source={history.present.timeline.scenePlacements?.[sceneEditor.clip.assetId]?.document.output}
          primary={sceneEditor.track.id === history.present.timeline.primaryTrackId} />
      </fieldset>
    </details>}
    {sceneEditor.inspector}
  </> : (
    <div className="divide-y divide-border">
      {selected?.kind==='clip' && sceneEditor.canOpen(selected) && !sceneEditor.isOpen && <Button type="button" disabled={sceneEditor.loading}
        onClick={()=>void sceneEditor.enter(selected)}>{sceneEditor.loading?'Opening scene…':'Edit scene'}</Button>}
      <LayerInspector
        spec={history.present}
        playhead={playhead} onSeek={seekPaused}
        selected={selected}
        onCommand={dispatchCommand}
        assetNames={assetNames}
        assetSizes={timelineContext.assets}
        sourceDuration={sourceDuration}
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
    </div>
  )
  const canEditCaptions = !payload.clip.originRevisionId
  const inspector = <>
    <div className={workspace.inspectorTabs} role="group" aria-label="Pengaturan klip">
      <button type="button" aria-pressed={inspectorTab === 'layer'} onClick={() => setInspectorTab('layer')}>Layer</button>
      {canEditCaptions && <button type="button" aria-pressed={inspectorTab === 'caption'} onClick={() => setInspectorTab('caption')}>Caption</button>}
      {styleSuggestion && <button type="button" aria-pressed={inspectorTab === 'style'} onClick={() => setInspectorTab('style')}>Gaya</button>}
    </div>
    {inspectorTab === 'layer' && layerInspector}
    {inspectorTab === 'caption' && <CaptionControls spec={history.present} onCommand={dispatchCommand}
      onEndEdit={() => { typing.current = null }} readOnly={editingLocked || captionLocked} />}
    {styleSuggestion && <div hidden={inspectorTab !== 'style'}>
      <ClipStylePanel
        embedded
        visible={inspectorTab === 'style'}
        video={primaryVideo}
        spec={history.present}
        onInsertGraphic={insertLookGraphic}
        suggestion={styleSuggestion}
        applied={history.present.clipStyle}
        duration={history.present.timeline.duration}
        auditioning={auditioning}
        auditionStyle={auditionStyle}
        disabled={editingLocked || exportPhase !== null}
        onPreview={previewClipStyle}
        onCancel={cancelClipStylePreview}
        onApply={applyClipStyle}
      />
    </div>}
  </>

  function selectTimeline(next: TimelineSelection | null) {
    if (next?.kind === 'clip' && next.clipId === sceneEditor.clip?.id) {
      sceneEditor.selectParent()
      setInspectorTab('layer')
      setSelected(next)
      return
    }
    sceneEditor.cancel()
    const track = next?.kind === 'clip' || next?.kind === 'track'
      ? history.present.timeline.tracks.find(item => item.id === next.trackId) : undefined
    setInspectorTab(track?.type === 'caption' && canEditCaptions ? 'caption' : 'layer')
    setSelected(next)
    if (next?.kind === 'clip' && track?.id.startsWith(CLIP_LAYER_TRACK_PREFIX)) void sceneEditor.enter(next)
  }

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
        inspectorKey={JSON.stringify([inspectorTab, selected])}
        analysis={(payload.analysis || payload.words.length > 0 || pauseReview.audioTracks.length > 0) && <ClipAnalysisPanel analysis={payload.analysis} spec={history.present}
          pausePanel={<PauseReviewPanel review={pauseReview} disabled={editingLocked} onCut={cutRanges}
            onPreview={range => auditionRange({ start: Math.max(0, range.start - .3), end: Math.min(timelineDuration, range.end + .3) })} />}
          onCut={editingLocked ? undefined : cutRanges} onPreview={auditionRange}
          onEdit={editingLocked || captionLocked ? undefined : transcript => dispatchCommand({ type: 'updateCaptions', captions: { transcript } })}
          words={payload.words} playhead={playhead} onSeek={seekPaused} />}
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
              sceneSelection={!positioningPlacement && inspectorTab === 'layer' && sceneEditor.interaction && sceneEditor.clip && sceneEditor.track ? {interaction:sceneEditor.interaction,clip:sceneEditor.clip,primary:sceneEditor.track.id===history.present.timeline.primaryTrackId} : undefined}
              sceneOverride={sceneEditor.override}
              assets={previewAssets}
              words={payload.words}
              playhead={playhead}
              playing={playing}
              auditionEnd={playing && rangePreview?.spec === history.present ? rangePreview.end : undefined}
              auditionStyle={auditionStyle}
              onPlayheadChange={setPlayhead}
              onPlayingChange={setPlaying}
              onPrimaryVideoChange={setPrimaryVideo}
              canvasSelection={sceneEditor.isOpen && !positioningPlacement && inspectorTab === 'layer' ? null : canvasSelection}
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
            {auditioning && <div role="status" className="flex items-center justify-between gap-2 border-t border-border bg-surface px-3 text-xs">
              <span>Pratinjau gaya</span>
              <Button type="button" variant="ghost" onClick={cancelClipStylePreview}>Batalkan</Button>
            </div>}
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
        inspector={inspector}
        timeline={
          <TimelineEditor
            pauses={pauseReview.pauses.filter(pause => pause.selected)}
            onEditScene={(trackId, clipId) => { setInspectorTab('layer'); void sceneEditor.enter({ trackId, clipId }) }}
            sceneLayers={sceneEditor.timeline}
            assets={previewAssets}
            spec={history.present}
            layerActions={<ClipTimelineLayerActions clipId={clipId} ownerId={ownerId} spec={history.present}
              playhead={playhead} assets={assets} disabled={editingLocked} generationEnabled={generationEnabled} onInsert={insertTimelineLayer} />}
            assetNames={assetNames}
            readOnly={editingLocked}
            candidateDuration={payload.clip.durationSec}
            sourceDuration={sourceDuration}
            playhead={playhead}
            selected={selected}
            onPlayheadChange={seekPaused}
            onSelectionChange={selectTimeline}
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
