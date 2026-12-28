'use client'
import { useBalance } from './Allowance'

import { Film, LayoutTemplate, Pause, Play, Redo2, Trash2, Undo2 } from 'lucide-react'
import dynamic from 'next/dynamic'
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { detachLayer, FRAME_ID, makeLayer, makeSoundLayer, mergeComposition, parseComposition, type Composition, type Layer, type LayerGroup, type VisualLayerKind, type Presentation } from '../../../../packages/hyperframes/src/layers'
import { getLayerSoundSegments, type LayerSoundSegment } from '../../../../packages/hyperframes/src/layer-audio'
import { makeGraphicAccent, type GraphicAccent } from '../../../../packages/hyperframes/src/graphic-accents'
import { findLayerStyle, insertLayerStyle } from '../../../../packages/hyperframes/src/layer-styles'
import { insertLayerModule, LAYER_MODULES } from '../../../../packages/hyperframes/src/layer-modules'
import { findSceneCuts, MIN_SCENE_TRANSITION_FRAMES, sceneTransitionKey, type SceneCut, type SceneTransition } from '../../../../packages/hyperframes/src/scene-transitions'
import type { HyperframeDraft } from '@/lib/hyperframes/types'
import type { SavedVideo } from '@/lib/hyperframes/exports'
import type { HyperframeExportMode } from '@/lib/hyperframes/exportMode'
import type { BrowserLayerStatus } from '@/lib/hyperframes/browserExportTypes'
import type { LayerGroupSuggestion, LayerSuggestion, PromptReviewChoice } from '@/lib/hyperframes/layers'
import { WorkerAvailability } from '@/components/WorkerAvailability'
import { uploadMediaAsset } from '../editor/assetUpload'
import { AddLayerForm, type LayerPrompt } from './AddLayerForm'
import { PersonalVideoButton } from './PersonalVideoButton'
import { referenceStyleId } from '@/lib/hyperframes/types'
import { openLayerForm } from './EmptyLayerRow'
import { DraftRecoveryPanel } from './DraftRecoveryPanel'
import type { StarterChoices } from './LayerStyleBrowser'
import { LayerTimeline } from './LayerTimeline'
import { LayerStarterTray } from './LayerStarterTray'
import { LayerGenerationStrip, LayerRowProgress } from './LayerGenerationStrip'
import { changedLayerFields, layerCommand, LayerRequestError, layerRequest } from './layerEditorClient'
import { applyTimelineTiming, nearestStarterCut, reorderSceneItem, makePendingLayerEditable, timelineRows, toggleLayerVisibility, trimLayer,
  type LayerTimingChange, type LayerTrim, type TimelineTimingPreview } from './layerTimelineState'
import { SceneCutControls } from './SceneCutControls'
import { SceneStrip } from './SceneStrip'
import { useLayerEditor } from './useLayerEditor'
import { useLayerSoundPlayback } from './useLayerSoundPlayback'
import { useBrowserLayerExport } from './useBrowserLayerExport'
import styles from './layerEditor.module.css'

const emptyImages: Record<string, string> = {}
const keyForCut = (cut: SceneCut) => sceneTransitionKey({ fromGroupId: cut.from.id, toGroupId: cut.to.id })
const setSceneTransition = (scene: Composition, cut: SceneCut, value: SceneTransition | null) => mergeComposition(scene, {
  changes: [], transitionChanges: [{ fromGroupId: cut.from.id, toGroupId: cut.to.id, value }],
})
const Canvas = dynamic(() => import('./LayerCanvas'), { ssr: false, loading: () => <div className={styles.canvasSkeleton} role="status" aria-label="Loading preview" /> })
const Inspector = dynamic(() => import('./LayerInspector'), { ssr: false, loading: () => <div className={styles.inspectorSkeleton} role="status" aria-label="Loading layer properties" /> })
const StyleBrowser = dynamic(() => import('./LayerStyleBrowser'), { ssr: false })

export type InitialLayerAction = { kind: 'manual'; layer: VisualLayerKind; graphic?: GraphicAccent } | { kind: 'sound'; soundId: string } |
  { kind: 'prompt'; input: LayerPrompt } | { kind: 'preset'; id: string; presentation: Presentation; options?: StarterChoices }

export function LayerBoard({ ownerId, projectId, revisionId, draft, generationEnabled, exportMode = 'legacy', targetExportId, initialAction, saveGuard, onAction, onStyle, onFork, onSaved }: {
  ownerId: string; projectId: string; revisionId: string; draft: HyperframeDraft; generationEnabled: boolean; initialAction?: InitialLayerAction
  saveGuard: RefObject<(() => Promise<void>) | null>
  exportMode?: HyperframeExportMode; targetExportId?: string
  onAction: () => void; onStyle: (id: string, presentation: Presentation) => void; onFork: (id: string) => void; onSaved: (opener: HTMLButtonElement) => void
}) {
  const editor = useLayerEditor(projectId, revisionId, ownerId)
  const { balance, refresh: refreshBalance } = useBalance()
  const tier = balance?.tier
  const scene = editor.document
  const remote = editor.remote
  const [selected, setSelected] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(new Set<string>())
  const [trim, setTrim] = useState<LayerTrim | null>(null)
  const [timingPreview, setTimingPreview] = useState<TimelineTimingPreview | null>(null)
  const [promptDrafts, setPromptDrafts] = useState<Record<string, string>>({})
  const [reviewed, setReviewed] = useState<ReadonlySet<string>>(new Set())
  const timeline = useRef<HTMLDivElement>(null)
  const [frame, setFrame] = useState(0)
  const frameRef = useRef(0)
  frameRef.current = frame
  const [playing, setPlaying] = useState(false)
  const { unlock: unlockSound, play: playSound } = useLayerSoundPlayback()
  const [selectedCut, setSelectedCut] = useState<{ key: string; anchor: HTMLButtonElement } | null>(null)
  const [cutPlayback, setCutPlayback] = useState<{ end: number; cut: SceneCut; value: SceneTransition | null } | null>(null)
  const [textReview, setTextReview] = useState<string[]>([])
  const [stylesOpen, setStylesOpen] = useState(false)
  const styleOpener = useRef<HTMLButtonElement>(null)
  const openStyles = (opener: HTMLButtonElement) => {
    styleOpener.current = opener
    setStylesOpen(true)
  }
  const layerDisclosure = useRef<HTMLDetailsElement>(null)
  const [busy, setBusy] = useState(false)
  const acting = useRef(false)
  const uploadedImages = useRef(new WeakMap<File, string>())
  const [render, setRender] = useState<SavedVideo | { id: string; status: 'queued' } | null>(null)
  const [rendering, setRendering] = useState(false)
  const local = useBrowserLayerExport(projectId, revisionId, ownerId, exportMode === 'browser')
  const phase = local.state.phase
  const localBusy = phase === 'preparing' || phase === 'rendering' || phase === 'saving'
  const [remoteAttempt, setRemoteAttempt] = useState<BrowserLayerStatus | null>(null)
  const attemptedId = local.state.phase === 'active-elsewhere' ? local.state.exportId : targetExportId
  useEffect(() => {
    if (exportMode !== 'browser' || !attemptedId || (phase !== 'active-elsewhere' && phase !== 'idle')) return
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    async function refresh() {
      try {
        const status = await layerRequest<BrowserLayerStatus>(`/api/hyperframes/projects/${projectId}/exports/${attemptedId}/browser`)
        if (!live || status.revisionId !== revisionId) return
        setRemoteAttempt(status)
        if (status.state === 'active') timer = setTimeout(() => void refresh(), 2500)
      } catch { if (live) setRemoteAttempt(null) }
    }
    void refresh()
    return () => { live = false; clearTimeout(timer) }
  }, [exportMode, attemptedId, projectId, revisionId, phase])
  const didInitialAction = useRef(false)
  const images = remote?.images ?? emptyImages
  const output = scene?.output ?? draft.output
  const { duration, fps } = output
  const limit = duration * fps
  const soundKey = useMemo(() => JSON.stringify(scene ? getLayerSoundSegments(scene) : []), [scene])
  const cuts = useMemo(() => scene ? findSceneCuts(scene) : [], [scene])
  const transitionStarterFrames = cuts.filter(cut => cut.maxFrames >= MIN_SCENE_TRANSITION_FRAMES).map(cut => cut.frame)
  const activeCut = selectedCut ? cuts.find(cut => keyForCut(cut) === selectedCut.key) : undefined
  const previewScene = useMemo(() => scene && cutPlayback ? setSceneTransition(scene, cutPlayback.cut, cutPlayback.value) : scene,
    [scene, cutPlayback])
  const cutPositions = [0, ...cuts.map(cut => cut.frame), limit]

  useEffect(() => {
    const flush = editor.flush
    saveGuard.current = flush
    return () => { if (saveGuard.current === flush) saveGuard.current = null }
  }, [editor.flush, saveGuard])

  useEffect(() => {
    if (!playing) return
    const abort = new AbortController()
    const start = frameRef.current
    const end = cutPlayback?.end ?? limit
    const segments = JSON.parse(soundKey) as LayerSoundSegment[]
    let animation = 0
    const schedule = (elapsed: () => number) => {
      if (abort.signal.aborted) return
      const tick = () => {
        const next = start + Math.floor(elapsed() * fps)
        if (next >= end) {
          setFrame(end - 1)
          setPlaying(false)
          setCutPlayback(null)
          return
        }
        setFrame(next)
        animation = requestAnimationFrame(tick)
      }
      animation = requestAnimationFrame(tick)
    }
    const silent = () => {
      const since = performance.now()
      schedule(() => (performance.now() - since) / 1000)
    }
    if (segments.length && start < end) {
      void playSound(segments, duration, start / fps, end / fps, abort.signal).then(schedule, cause => {
        if (abort.signal.aborted) return
        setError(cause)
        silent()
      })
    } else silent()
    return () => { abort.abort(); cancelAnimationFrame(animation) }
  }, [fps, limit, duration, playing, cutPlayback, playSound, soundKey])

  const pollingExport = render?.status === 'queued' || render?.status === 'rendering'
  useEffect(() => {
    if (!pollingExport || !render) return
    const exportId = render.id
    let active = true
    const poll = async () => {
      const response = await layerRequest<{ videos: SavedVideo[] }>('/api/hyperframes/projects/' + projectId + '/exports')
      const video = response.videos.find(item => item.id === exportId)
      if (active && video) setRender(video)
    }
    void poll().catch(() => undefined)
    const id = window.setInterval(() => { void poll().catch(() => undefined) }, 1600)
    return () => { active = false; clearInterval(id) }
  }, [pollingExport, projectId, render?.id])

  const layer = scene?.layers.find(item => item.id === selected)
  const group = scene?.groups.find(item => item.id === selected)
  const savedLayers = new Set(remote?.document.layers.map(item => item.id))
  const workingLayers = new Set(scene?.layers.map(item => item.id))
  const pending = (remote?.pending ?? []).filter(item => savedLayers.has(item.id) === workingLayers.has(item.id) &&
    (!item.groupId || scene?.groups.some(candidate => candidate.id === item.groupId)))
  const waiting = pending.find(item => item.id === selected && !workingLayers.has(item.id))
  const generation = remote?.generation
  const sceneRun = generation?.scene ?? null
  const generationShots = sceneRun?.shotRepair?.shots
  const firstReadyShot = generationShots?.find(shot => shot.state === 'ready')
  const previewedRun = useRef<string | null>(null)
  useEffect(() => {
    if (!sceneRun || !firstReadyShot || previewedRun.current === sceneRun.runId) return
    previewedRun.current = sceneRun.runId
    if (firstReadyShot.start > 0 && frameRef.current === 0 && !playing && !selected) setFrame(firstReadyShot.start)
  }, [sceneRun, firstReadyShot, playing, selected])
  const promptsPending = pending.some(item => item.status === 'pending') || remote?.state === 'generating' || remote?.state === 'pending'
  const lastRunning = useRef(false)
  useEffect(() => {
    if (lastRunning.current && !promptsPending) refreshBalance?.()
    lastRunning.current = promptsPending
  }, [promptsPending, refreshBalance])
  const layerRuns = generation?.byLayer ?? {}
  const names = Object.fromEntries([...(scene?.layers ?? []), ...pending].map(item => [item.id, item.name]))
  const selectedSlot = sceneRun?.slots?.find(slot => slot.id === selected)
  const selectedRun = selected ? layerRuns[selected] ?? (waiting && selectedSlot ? sceneRun ?? undefined : undefined) : undefined
  const dependencyName = selectedSlot?.dependencyId ? names[selectedSlot.dependencyId] ?? selectedSlot.dependencyId : undefined
  const rowStatuses: Record<string, React.ReactNode> = Object.fromEntries([
    ...(sceneRun?.slots ?? []).filter(slot => slot.state === 'pending' && slot.dependencyId).map(slot => [
      slot.id, 'Waiting for ' + (names[slot.dependencyId!] ?? slot.dependencyId),
    ]),
    ...Object.entries(layerRuns).map(([id, run]) => [id, <LayerRowProgress key={run.runId + ':' + run.attempt}
      run={run} observedAt={generation?.observedAt} reconnecting={editor.reconnecting} />]),
  ])
  for (const item of scene?.groups ?? []) {
    if (expanded.has(item.id)) continue
    const generating = new Set(pending.filter(slot => slot.groupId === item.id && slot.status === 'pending').map(slot => slot.id))
    for (const member of scene!.layers) {
      const run = layerRuns[member.id]
      if (member.groupId === item.id && run && !run.finishedAt) generating.add(member.id)
    }
    if (generating.size) {
      const status = rowStatuses[item.id]
      rowStatuses[item.id] = <>{status}{status ? ' · ' : ''}{generating.size} {generating.size === 1 ? 'layer' : 'layers'} generating</>
    }
  }
  const trimItem = trim && (scene?.layers.find(item => item.id === trim.id) ?? scene?.groups.find(item => item.id === trim.id))
  const legacyTiming = trim && trimItem ? { id: trim.id, start: trimItem.start, end: trimItem.end, [trim.edge]: trim.frame } : undefined
  const timing = timingPreview?.ranges ?? legacyTiming
  const previewRange = timingPreview?.ranges.find(range => range.id === selected)
  const previewFrame = previewRange ? Math.max(previewRange.start, Math.min(frame, previewRange.end - 1))
    : legacyTiming && trim ? Math.max(0, trim.frame - (trim.edge === 'end' ? 1 : 0)) : frame
  const setError = (cause: unknown) => editor.setError(cause instanceof LayerRequestError ? cause : new LayerRequestError(cause instanceof Error ? cause.message : 'The edit failed. Try again.'))
  const perform = async (action: () => Promise<void>) => {
    if (acting.current) return false
    acting.current = true
    setBusy(true)
    editor.setError(null)
    try { await action(); return true }
    catch (cause) { setError(cause); return false }
    finally { acting.current = false; setBusy(false) }
  }
  const change = (build: (current: Composition) => Composition, session?: string) => {
    if (tier?.manual === false) return false
    const current = editor.current()
    if (!current) return false
    try { editor.edit(parseComposition(build(current)), session); return true }
    catch (cause) { setError(cause); return false }
  }
  const updateLayer = (id: string, patch: Partial<Layer>, session?: string) => change(current => ({
    ...current, layers: current.layers.map(item => item.id === id ? {
      ...item, ...(item.kind === 'text' && item.textFit && 'text' in patch && patch.text !== item.text ? { textFit: null } : {}), ...patch,
    } as Layer : item),
  }), session)
  const updateGroup = (id: string, patch: Partial<LayerGroup>) => change(current => ({
    ...current, groups: current.groups.map(item => item.id === id ? { ...item, ...patch } : item),
  }))
  const selectLayer = (id: string) => {
    setSelectedCut(null)
    if (cutPlayback) { setPlaying(false); setCutPlayback(null) }
    setSelected(id)
    const target = scene?.layers.find(item => item.id === id) ?? scene?.groups.find(item => item.id === id)
    if (target && !playing && (frame < target.start || frame >= target.end)) setFrame(target.start)
  }
  const showGenerationSlot = (id: string) => {
    const shot = generationShots?.find(candidate => candidate.id === id)
    if (shot) {
      const group = scene?.groups.find(candidate => candidate.id === id)
      if (group) selectLayer(id)
      setPlaying(false)
      setFrame(group?.start ?? shot.start)
      return
    }
    const item = scene?.layers.find(candidate => candidate.id === id) ?? pending.find(candidate => candidate.id === id)
    if (!item) return
    const parent = scene?.groups.find(candidate => candidate.id === item.groupId)
    if (parent?.presentation === 'grouped') setExpanded(previous => new Set(previous).add(parent.id))
    selectLayer(id)
    requestAnimationFrame(() => timeline.current?.querySelector(`[data-layer-id="${id}"]`)
      ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }))
  }
  const selectScene = (next: LayerGroup) => {
    selectLayer(next.id)
    setPlaying(false)
    setFrame(next.start)
  }
  const selectSceneCut = (cut: SceneCut, anchor: HTMLButtonElement) => {
    setPlaying(false)
    setCutPlayback(null)
    setTrim(null)
    setSelected(null)
    setSelectedCut({ key: keyForCut(cut), anchor })
    setFrame(Math.max(cut.from.start, cut.frame - Math.max(1, Math.ceil((cut.transition?.durationFrames ?? 0) / 2))))
  }
  const closeSceneCut = () => {
    if (cutPlayback) { setPlaying(false); setCutPlayback(null) }
    setSelectedCut(null)
    selectedCut?.anchor.focus({ preventScroll: true })
  }
  const playSceneCut = (cut: SceneCut, value: SceneTransition | null) => {
    unlockSound()
    setTrim(null)
    setFrame(Math.max(cut.from.start, cut.frame - Math.round(fps * .65)))
    setCutPlayback({ end: Math.min(cut.to.end, cut.frame + Math.round(fps * .65)), cut, value })
    setPlaying(true)
  }
  const finishTrim = (edit: LayerTrim) => {
    setTrim(null)
    setPlaying(false)
    if (change(current => trimLayer(current, edit))) setFrame(Math.max(0, edit.frame - (edit.edge === 'end' ? 1 : 0)))
  }
  const finishTiming = (ranges: LayerTimingChange[]) => {
    setTimingPreview(null)
    setPlaying(false)
    const active = ranges.find(range => range.id === selected) ?? ranges[0]
    if (active && change(current => applyTimelineTiming(current, ranges))) {
      setFrame(current => Math.max(active.start, Math.min(current, active.end - 1)))
    }
  }
  const removeSelection = () => {
    if (!scene || (!layer && !group)) return
    const position = timelineRows(scene, pending, expanded).findIndex(row => row.item.id === selected)
    if (!change(current => mergeComposition(current, {
      changes: layer ? [{ id: layer.id, value: null }] : [],
      ...(group ? { groups: current.groups.filter(item => item.id !== group.id) } : {}),
    }))) return
    const next = timelineRows(editor.current()!, pending.filter(item => item.id !== selected), expanded)
    const nextId = next[Math.max(0, Math.min(position, next.length - 1))]?.item.id ?? null
    setSelected(nextId)
    requestAnimationFrame(() => {
      (timeline.current?.querySelector<HTMLElement>(`[data-layer-id="${nextId}"] [data-select-layer]`) ?? timeline.current?.querySelector('summary'))?.focus({ preventScroll: true })
    })
  }
  const shiftGroup = (start: number) => {
    if (!group) return
    const shift = start - group.start
    change(current => ({
      ...current,
      groups: current.groups.map(item => item.id === group.id ? { ...item, start, end: item.end + shift } : item),
      layers: current.layers.map(item => item.groupId === group.id ? { ...item, start: item.start + shift, end: item.end + shift } : item),
    }))
  }
  const add = (kind: VisualLayerKind, graphic?: GraphicAccent, at = frame) => {
    const id = crypto.randomUUID()
    const added = change(current => {
      if (graphic) {
        const active = current.groups.find(item => item.scene && !item.hidden && item.start <= frame && frame < item.end)
        const groupId = active?.id ?? null
        const caption = current.layers.find(item => item.groupId === groupId && item.kind === 'text')
        const fresh = makeGraphicAccent(graphic, id, frame, active?.end ?? limit, current.output,
          caption?.kind === 'text' ? caption.color : '#eeae35')
        fresh.groupId = groupId
        const layers = [...current.layers]
        layers.splice(caption ? layers.indexOf(caption) : layers.length, 0, fresh)
        return { ...current, layers }
      }
      const fresh = makeLayer(kind, id, at, limit)
      return { ...current, layers: kind === 'background' ? [fresh, ...current.layers] : [...current.layers, fresh] }
    })
    if (added) setSelected(id)
    return added
  }
  const addSound = (soundId: string, at = frame) => {
    const cue = makeSoundLayer(crypto.randomUUID(), soundId, at, limit, fps)
    const added = change(current => ({ ...current, layers: [...current.layers, cue] }))
    if (added) setSelected(cue.id)
    return added
  }
  const insert = (id: string, presentation: Presentation, options?: StarterChoices, at = frame) => {
    const instance = crypto.randomUUID()
    const chosen = findLayerStyle(id)
    if (LAYER_MODULES.some(module => module.id === id)) {
      if (change(current => insertLayerModule(current, id, instance, frame, presentation, options))) {
        const inserted = editor.current()!
        const first = inserted.layers.filter(item => item.id.startsWith(instance + '-'))
        const groupId = inserted.groups.find(item => item.id === instance + '-style')?.id
        setSelected((presentation === 'grouped' && groupId) || (first.find(item => item.kind === 'text') ?? first[0])?.id || null)
      }
      return
    }
    if (!chosen) return false
    const inserted = change(current => {
      if (!chosen.effect || chosen.effect === 'grain') return insertLayerStyle(current, id, instance, at, presentation)
      if (!options?.targetId || ![...current.layers.filter(layer => layer.kind !== 'sound'), ...current.groups].some(item => item.id === options.targetId)) {
        throw new Error('Choose a layer or group for this effect.')
      }
      return insertLayerStyle(current, id, instance, frame, presentation, options.targetId)
    })
    if (!inserted) return false
    const groupId = instance + '-style'
    const separate = presentation === 'separate' && editor.current()?.layers.find(item => item.groupId === groupId && item.kind === 'text')
    setSelected(chosen.effect ? instance + '-effect' : separate ? separate.id : groupId)
    return true
  }
  const placeStarter = (id: string, at = frame) => {
    if (id === 'transition') {
      const cutFrame = nearestStarterCut(transitionStarterFrames, at)
      const cut = cuts.find(item => item.frame === cutFrame)
      if (!cut) return false
      const transition: SceneTransition = {
        fromGroupId: cut.from.id, toGroupId: cut.to.id, style: 'fade-through-color',
        durationFrames: Math.min(9, cut.maxFrames),
      }
      if (!change(current => setSceneTransition(current, cut, transition))) return false
      at = cut.frame
    } else {
      const added = id === 'background' ? add('background', undefined, at)
        : id === 'sound-effect' ? addSound('builtin:sfx:whoosh', at) : insert(id, 'separate', undefined, at)
      if (!added) return false
    }
    setPlaying(false)
    setCutPlayback(null)
    setSelectedCut(null)
    setFrame(at)
    return true
  }
  const [personalEdit,setPersonalEdit] = useState<LayerPrompt | null>(null)
  const prompt = ({ file, ...input }: LayerPrompt, fundingId?:string) => perform(async () => {
    if (file) {
      input.assetId = uploadedImages.current.get(file) ?? await uploadImage(file)
      uploadedImages.current.set(file, input.assetId)
    }
    await editor.flush()
    const item = await layerCommand<{ layerId: string }>(editor.path + '/prompt', {
      ...input, frame, fundingId, refinePrompts: draft.refinePrompts !== false,
    }).catch(error => {
      if (error instanceof LayerRequestError && ['KEY_REQUIRED','PERSONAL_LIMIT','POOL_PENDING','POOL_FULL'].includes(error.code)) setPersonalEdit(input)
      throw error
    }).finally(() => refreshBalance?.())
    setPersonalEdit(null)
    if (!input.targetId && !input.groupId) setSelected(current => current === selected ? item.layerId : current)
    await editor.refresh()
  })
  const retryPrompt = (runId: string, fundingId?: string) => {
    if (FRAME_ID.test(runId)) void perform(async () => {
      await layerCommand(editor.path + '/retry', { runId, fundingId }).finally(() => refreshBalance?.())
      await editor.refresh()
    })
  }
  const sendLayerPrompt = () => {
    const id = (layer ?? group)?.id
    if (!id) return
    const value = promptDrafts[id]
    if (!value?.trim() || selectedRun && !selectedRun.finishedAt || pending.some(item => item.id === id && item.status === 'pending')) return
    void prompt({ prompt: value, ...(group ? { groupId: id } : { targetId: id }) }).then(sent => {
      if (sent) setPromptDrafts(drafts => drafts[id] === value ? { ...drafts, [id]: '' } : drafts)
    })
  }
  const applyPrompt = (result: LayerGroupSuggestion | LayerSuggestion, choices: PromptReviewChoice[]) =>
    void perform(async () => {
      await editor.flush()
      await layerCommand(editor.path + '/apply-prompt-result', { runId: result.id, choices })
      await editor.refresh()
    })
  useEffect(() => {
    if (!scene || !initialAction || didInitialAction.current) return
    didInitialAction.current = true
    if (initialAction.kind === 'manual') add(initialAction.layer, initialAction.graphic)
    if (initialAction.kind === 'sound') addSound(initialAction.soundId)
    if (initialAction.kind === 'prompt') void prompt(initialAction.input)
    if (initialAction.kind === 'preset') insert(initialAction.id, initialAction.presentation, initialAction.options)
    onAction()
  }, [scene, initialAction]) // The opening action is a single command.

  async function uploadImage(file: File) {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || !file.size || file.size > 10 * 1024 * 1024) {
      throw new LayerRequestError('Choose a PNG, JPEG, or WebP image up to 10 MiB.')
    }
    const uploaded = await uploadMediaAsset(projectId, file, () => {})
    const deadline = Date.now() + 60000
    do {
      const response = await layerRequest<{ assets: Array<{ id: string; status: string }> }>('/api/projects/' + projectId + '/assets')
      const status = response.assets.find(item => item.id === uploaded.id)?.status
      if (status === 'failed') throw new LayerRequestError('The image could not be verified.')
      if (status === 'ready') {
        await layerRequest(editor.path + '/assets', 'POST', { assetId: uploaded.id })
        await editor.refresh()
        return uploaded.id
      }
      await new Promise(resolve => setTimeout(resolve, 900))
    } while (Date.now() < deadline)
    throw new LayerRequestError('The image is still processing. Try again.')
  }

  function move(direction: number) {
    change(current => reorderSceneItem(current, selected, direction))
  }
  async function renderNow() {
    const snapshot = editor.current()
    if (!snapshot || rendering) return
    setRendering(true)
    editor.setError(null)
    try {
      const result = await layerCommand<{ exportId: string }>(editor.path + '/render', { document: snapshot })
      setRender({ id: result.exportId, status: 'queued' })
    } catch (cause) { setError(cause) } finally { setRendering(false) }
  }
  async function retryRender(exportId: string) {
    setRendering(true)
    try {
      await layerCommand('/api/hyperframes/projects/' + projectId + '/exports/' + exportId + '/retry', {})
      setRender({ id: exportId, status: 'queued' })
    } catch (cause) { setError(cause) } finally { setRendering(false) }
  }
  const workerProgress = remote?.workerProgress
  const renderProgress = render && 'workerProgress' in render ? render.workerProgress : undefined
  const expiredLayerRun = workerProgress?.timedOut ? workerProgress.runId : null
  const expiredPrompt = expiredLayerRun ? Object.values(generation?.byLayer ?? {}).find(run => run.runId === expiredLayerRun) : undefined
  const renderLabel = promptsPending || generationShots?.some(shot => shot.state === 'failed') ? 'Render ready layers' : 'Render MP4'
  const readyCount = scene?.layers.length ?? 0
  const preview = tier?.preview !== false && scene && readyCount > 0
  const canRender = scene?.layers.some(item => {
    const parent = scene.groups.find(candidate => candidate.id === item.groupId)
    return !item.hidden && item.kind !== 'effect' && item.kind !== 'sound' && (!parent || (!parent.hidden && item.start < parent.end && item.end > parent.start))
  })
  const latestSuggestions = new Map((remote?.suggestions ?? []).map(item => [item.targetId, item]))
  const latest = selected && !pending.some(item => item.id === selected && item.status === 'pending') ? latestSuggestions.get(selected) : undefined
  const suggestion = latest && !reviewed.has(latest.id) && (!latest.applied || JSON.stringify(latest.layer) === JSON.stringify(layer)) ? latest : undefined
  const orphans = [...latestSuggestions.values()].filter(item => !item.applied && !workingLayers.has(item.targetId) && !reviewed.has(item.id))
  const markReviewed = (id: string) => setReviewed(current => new Set([...current, id]))
  const copySuggestion = (result: LayerSuggestion) => {
    const id = crypto.randomUUID()
    if (change(current => ({ ...current, layers: [...current.layers, { ...result.layer, id, groupId: null }] }))) {
      markReviewed(result.id)
      setSelected(id)
    }
  }
  const accepting = (result: LayerSuggestion) => {
    if (!layer || layer.id !== result.targetId) return
    const fields = changedLayerFields(result.before, result.layer)
    if (!fields.length) { markReviewed(result.id); return }
    applyPrompt(result, [{ id: layer.id, fields, current: Object.fromEntries(Object.entries(layer).filter(([field]) => fields.includes(field))) }])
  }
  const generating = pending.filter(item => item.status === 'pending').length
  const showStarters = scene && !layer && !group && !waiting && !activeCut && tier?.manual !== false
  const waitingForRetry = (runId: string) => runId === expiredLayerRun ||
    [sceneRun, ...Object.values(layerRuns)].some(run => run?.runId === runId && !!run.finishedAt)
  const animatingRows = new Set(pending.filter(item => item.status === 'pending' && !waitingForRetry(item.runId)).map(item => item.id))
  const sceneGenerating = (remote?.state === 'pending' || remote?.state === 'generating') &&
    (sceneRun ? !waitingForRetry(sceneRun.runId) : !workerProgress?.timedOut)
  const generationAnimating = sceneGenerating || animatingRows.size > 0

  return <div className={styles.board} onKeyDown={event => {
    if ((event.target as HTMLElement).closest('input, textarea, select, [contenteditable="true"]')) return
    if (event.key === 'Escape' && !event.defaultPrevented && !stylesOpen && !activeCut && !trim && !timingPreview) setSelected(null)
    if (event.key === 'Delete' && (layer || group)) { event.preventDefault(); removeSelection() }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault()
      if (event.shiftKey) editor.redo()
      else editor.undo()
    }
  }}>
    <LayerGenerationStrip run={sceneRun} observedAt={generation?.observedAt} reconnecting={editor.reconnecting}
      layerNames={names} selectedId={selected} onSelectSlot={showGenerationSlot} onRetry={retryPrompt}
      availability={workerProgress && <WorkerAvailability snapshot={workerProgress.availability} />} />
    <div className={styles.panelTop}>
      <h2>Composition</h2>
      <div className={styles.actions}>
        <button type="button" className={styles.button} disabled={!scene || tier?.manual === false} aria-haspopup="dialog"
          onClick={event => openStyles(event.currentTarget)}><LayoutTemplate size={16} aria-hidden="true" /> Add starter</button>
        <button type="button" className={styles.primary} onClick={() => {
          if (exportMode === 'browser') { const snapshot = editor.current(); if (snapshot) void local.render(snapshot) }
          else void renderNow()
        }} disabled={!canRender || !!trim || !!timingPreview || rendering || localBusy || exportMode === 'paused'}>
          <Film size={16} aria-hidden="true" /> {rendering ? 'Queuing render' : renderLabel}
        </button>
      </div>
    </div>
    {exportMode === 'paused' && <p role="status">Rendering is temporarily paused. Saved videos are available.</p>}
    {exportMode === 'browser' && (phase !== 'idle' || remoteAttempt || local.downloadable || local.recoveryFiles.length > 0) && <div className={styles.status} role="status">
      {local.state.phase === 'preparing' && 'Preparing media'}
      {local.state.phase === 'rendering' && `Rendering ${local.state.frame} of ${local.state.total}`}
      {local.state.phase === 'saving' && `Saving video ${Math.round(local.state.progress * 100)}%`}
      {(local.state.phase === 'saved' || ((phase === 'idle' || phase === 'active-elsewhere') && remoteAttempt?.state === 'ready')) && <>
        MP4 saved. <button type="button" className={styles.button} onClick={event => onSaved(event.currentTarget)}>Saved videos</button>
        <a className={styles.button} href="/projects?view=video">View history</a>
      </>}
      {(phase === 'idle' || phase === 'active-elsewhere') && remoteAttempt?.state === 'active' && 'Another export attempt is still active.'}
      {(phase === 'idle' || phase === 'active-elsewhere') && remoteAttempt?.state === 'retryable' && !local.hasFileFor(remoteAttempt.exportId) &&
        <button type="button" className={styles.button} onClick={() => void local.retry(remoteAttempt.exportId)}>Retry render</button>}
      {local.state.phase === 'failed' && <>
        <span>{local.state.reason}</span>
        {local.state.file ? <button type="button" className={styles.button} onClick={() => void local.retrySave()}>Retry save</button>
          : local.state.exportId && <button type="button" className={styles.button} onClick={() => {
            if (local.state.phase === 'failed' && local.state.exportId) void local.retry(local.state.exportId)
          }}>Retry render</button>}
      </>}
      {localBusy && <button type="button" className={styles.button} onClick={local.cancel}>Cancel</button>}
      {tier?.download !== false && local.downloadable && <button type="button" className={styles.button} onClick={() => local.download()}>Download MP4</button>}
      {local.storageUnavailable && local.downloadable && phase !== 'saved' && <p>Save or download the MP4 before closing this tab.</p>}
      {!localBusy && local.recoveryFiles.filter(item => !(local.state.phase === 'failed' && local.state.file && local.state.exportId === item.id))
        .map(item => <div key={item.id} className={styles.actions}>
          <span>MP4 ready to save · {new Date(item.updatedAt).toLocaleTimeString()}</span>
          <button type="button" className={styles.button} disabled={remoteAttempt?.exportId === item.id && remoteAttempt.state === 'active'}
            onClick={() => void local.retrySave(item.id)}>Resume save</button>
          <button type="button" className={styles.button} onClick={() => local.download(item.id)}>Download MP4</button>
          <button type="button" className={styles.button} onClick={() => void local.discardRecovery(item.id)}>Discard local copy</button>
        </div>)}
    </div>}
    {editor.error && <div role="alert" className={styles.error}>
      <p>{editor.error.message}</p>
      {personalEdit && <PersonalVideoButton label="Continue with my key" onConfirm={id => void prompt(personalEdit,id)} />}
      {editor.error.code === 'LAYER_CONFLICT'
        ? <div className={styles.actions}><button type="button" className={styles.button} onClick={editor.reload}>Reload saved version</button><button type="button" className={styles.button} onClick={() => void perform(async () => {
          const result = await layerCommand<{ revisionId: string }>(editor.path + '/fork', { document: editor.current() })
          await editor.discardDraft().catch(() => {})
          onFork(result.revisionId)
        })}>Save as a new version</button></div>
        : <button type="button" className={styles.button} onClick={() => {
          editor.setError(null)
          if (editor.dirty || editor.hasUnconfirmedSave) void editor.flush().catch(() => undefined)
          else void editor.refresh()
        }}>Retry</button>}
    </div>}
    {remote && editor.overlappingDraft && <DraftRecoveryPanel key={'overlap:' + remote.sequence}
      drafts={[editor.overlappingDraft]} review={editor.overlappingDraft} document={remote.document} version={remote.version}
      busy={busy || editor.saving}
      onRestore={(_record, fields) => {
        if (fields && !editor.resolveOverlappingDraft(fields, remote.sequence)) setError(new Error('Review the latest saved values or save your edits as a new version.'))
      }}
      onDiscard={editor.reload}
      onFork={(_record, document) => void perform(async () => {
        const result = await layerCommand<{ revisionId: string }>(editor.path + '/fork', { document })
        await editor.discardDraft().catch(() => {})
        onFork(result.revisionId)
      })} />}
    {remote && editor.recoverable.length > 0 && <DraftRecoveryPanel key={remote.sequence + ':' + editor.reviewDraft?.id}
      drafts={editor.recoverable} review={editor.reviewDraft}
      document={remote.document} version={remote.version} busy={busy || editor.saving || editor.dirty}
      onRestore={(record, fields) => void perform(async () => {
        const restored = await editor.restoreDraft(record, fields, fields ? remote.sequence : undefined)
        if (!restored && fields) throw new LayerRequestError('The draft could not be applied. Review the saved timeline or save it as a new version.')
      })}
      onDiscard={record => void perform(() => editor.discardDraft(record))}
      onFork={(record, document) => void perform(async () => {
        const result = await layerCommand<{ revisionId: string }>(editor.path + '/fork', { document })
        await editor.discardDraft(record).catch(() => {})
        onFork(result.revisionId)
      })} />}
    {remote?.error && remote.state === 'failed' && !sceneRun && !pending.some(item => item.status === 'failed') && <div role="status" className={styles.status}>
      {remote.error}
      <button type="button" className={styles.button} onClick={() => void perform(async () => {
        await layerCommand(editor.path + '/resume', {})
        await editor.refresh()
      })}>Retry with Luna</button>
      <PersonalVideoButton styleReference={!!referenceStyleId(draft)} label="Retry with my key" onConfirm={fundingId => void perform(async () => {
        await layerCommand(editor.path + '/resume',{fundingId}); await editor.refresh()
      })} />
    </div>}
    {promptsPending && workerProgress && (!sceneRun || expiredLayerRun && expiredLayerRun !== sceneRun.runId) && <div className={styles.status}>
      {expiredLayerRun && <><span>Processing timed out</span>
        {(!generation || expiredPrompt?.retryable) && <button type="button" className={styles.button} disabled={busy} onClick={() => void perform(async () => {
          await layerCommand(editor.path + '/retry', { runId: expiredLayerRun })
          await editor.refresh()
        })}>Retry generation</button>}</>}
      <WorkerAvailability snapshot={workerProgress.availability} />
    </div>}
    {render && <div className={styles.status} role="status">
      {render.status === 'ready' ? <>
        MP4 tersimpan. <button type="button" className={styles.button} onClick={event => onSaved(event.currentTarget)}>Saved videos</button>
        <a className={styles.button} href="/projects?view=video">Lihat di Riwayat</a>
      </>
        : render.status === 'failed' || renderProgress?.timedOut ? <>
          {renderProgress?.timedOut ? 'Processing timed out' : 'Render failed'}{' '}
          <button type="button" className={styles.button} disabled={rendering} onClick={() => void retryRender(render.id)}>Retry render</button></>
          : render.status === 'rendering' ? 'Rendering MP4' : 'Render queued'}
      {renderProgress && <WorkerAvailability snapshot={renderProgress.availability} />}
    </div>}
    <div className={styles.editGrid}>
      <section className={styles.previewArea} aria-label="Preview">
        <div className={styles.monitorBar}><h3>Preview</h3><span>{output.width} × {output.height} · {fps} fps</span></div>
        <div className={styles.monitorWell}>
          <div className={styles.previewFrame} style={{ '--frame-ratio': output.width / output.height } as React.CSSProperties}>
            {preview && previewScene ? <Canvas scene={previewScene} images={images} frame={previewFrame} timing={timing} onTextReview={setTextReview}
              interaction={tier?.manual === false ? undefined : {
                selected, expanded, onSelect: selectLayer, onExpand: id => setExpanded(old => new Set(old).add(id)),
                onPause: () => { setPlaying(false); setCutPlayback(null) }, onCommit: change,
              }} />
              : (!scene && !editor.error) || promptsPending ? <div className={styles.canvasSkeleton} data-generating={promptsPending ? generationAnimating : undefined}
                role="status" aria-label={promptsPending && !generationAnimating ? "Preview waiting for generation to resume" : "Preparing preview"} />
                : <p className={styles.previewEmpty}>{scene ? 'Add a layer to start the preview.' : 'Preview unavailable.'}</p>}
          </div>
        </div>
        <div className={styles.transport}>
          <button type="button" className={styles.iconButton} disabled={!preview} aria-label={playing ? 'Pause preview' : 'Play preview'} onClick={() => {
            setCutPlayback(null)
            if (!playing) unlockSound()
            if (!playing && frame >= limit - 1) setFrame(0)
            setPlaying(!playing)
          }}>{playing ? <Pause aria-hidden size={17} /> : <Play aria-hidden size={17} />}</button>
          <span className={styles.timecode}>{(previewFrame / fps).toFixed(2)} / {duration}s</span>
          {textReview.length > 0 && <span role="status" className={styles.textReview}>Text needs review</span>}
          <span className={styles.saveStatus} role="status">{editor.deviceDraft === 'saved'
            ? editor.saving ? 'Saving · Saved on this device' : 'Saved on this device'
            : editor.saving ? 'Saving' : editor.dirty || editor.hasUnconfirmedSave ? 'Unsaved changes' : remote ? 'Saved' : ''}
            {editor.deviceDraft === 'unavailable' && ' · Reload recovery unavailable'}
          </span>
        </div>
      </section>

      <div ref={timeline} className={styles.timelineSection}>
        <div className={styles.timelineTools}>
          <div className={styles.timelineHeading}><h3>Timeline</h3><span role="status">{readyCount} ready{generating > 0 ? ' · ' + generating + ' generating' : ''}</span></div>
          <div className={styles.timelineActions}>
            {scene && tier?.manual !== false && <>
              <button type="button" className={styles.iconButton} disabled={!editor.canUndo} onClick={editor.undo} aria-label="Undo" title="Undo"><Undo2 aria-hidden size={16} /></button>
              <button type="button" className={styles.iconButton} disabled={!editor.canRedo} onClick={editor.redo} aria-label="Redo" title="Redo"><Redo2 aria-hidden size={16} /></button>
              <button type="button" className={styles.deleteButton} disabled={!layer && !group} onClick={removeSelection} aria-label="Delete selected layer or group" title="Delete selection">
                <Trash2 aria-hidden size={16} />
              </button>
            </>}
            <AddLayerForm images={images} enabled={generationEnabled} busy={busy || !scene} onAdd={add} onPrompt={prompt} onSound={addSound} disclosureRef={layerDisclosure}
              targets={scene ? [...scene.layers.filter(item => item.kind !== 'effect' && item.kind !== 'sound'), ...scene.groups] : []} />
          </div>
        </div>
        {scene ? <LayerTimeline scene={scene} pending={pending} loading={Boolean(promptsPending)} generationAnimating={generationAnimating} animatingRows={animatingRows} frame={previewFrame} selected={selected} expanded={expanded} trim={trim}
          timingPreview={timingPreview} onTimingPreview={next => { if (next) setPlaying(false); setTimingPreview(next) }}
          onTimingCommit={finishTiming} rowStatuses={rowStatuses} readOnly={tier?.manual === false}
          sceneStrip={<SceneStrip scene={scene} cuts={cuts} frame={previewFrame} selectedCut={activeCut ? keyForCut(activeCut) : null}
            reviewIds={textReview} onSelectScene={selectScene} onSelectCut={selectSceneCut} />}
          onSeek={next => { setCutPlayback(null); setPlaying(false); setFrame(next) }} onSelect={selectLayer}
          onClearSelection={activeCut ? undefined : () => setSelected(null)}
          onDropStarter={tier?.manual === false ? undefined : placeStarter} transitionStarterFrames={transitionStarterFrames}
          onExpand={id => setExpanded(old => {
            const next = new Set(old)
            if (next.has(id)) next.delete(id)
            else next.add(id)
            return next
          })}
          onVisibility={id => change(current => toggleLayerVisibility(current, id))}
          onTrimPreview={next => { if (next) setPlaying(false); setTrim(next) }} onTrim={finishTrim}
          onRetry={retryPrompt} onActivateEmpty={() => openLayerForm(layerDisclosure)} /> : <div className={styles.shelfSkeleton} role="status" aria-label="Loading timeline" />}
        {(layer || group || waiting || showStarters) && <a className={styles.mobileProperties} href="#layer-properties">{showStarters ? "Layer starters" : "Layer properties"} <span aria-hidden="true">↓</span></a>}
        {orphans.map(result => <div key={result.id} className={styles.status}>
          The prompt result for {result.layer.name} is available.
          <button type="button" className={styles.button} onClick={() => copySuggestion(result)}>Add as a new layer</button>
        </div>)}
      </div>

      {activeCut && selectedCut && <SceneCutControls key={selectedCut.key} cut={activeCut} anchor={selectedCut.anchor} fps={fps}
        onPreview={value => playSceneCut(activeCut, value)} onClose={closeSceneCut}
        onApply={value => { if (change(current => setSceneTransition(current, activeCut, value))) closeSceneCut() }} />}
      {showStarters ? <LayerStarterTray canAddTransition={transitionStarterFrames.length > 0} onBrowse={openStyles} onAdd={id => {
        if (placeStarter(id) && id !== 'transition') requestAnimationFrame(() => {
          const target = timeline.current?.querySelector<HTMLElement>('[data-select-layer][aria-pressed="true"]') ??
            timeline.current?.querySelector<HTMLElement>('input[type="range"]')
          target?.focus({ preventScroll: true })
        })
      }} /> : scene && <Inspector key={selected ?? 'empty'} scene={scene} layer={layer} group={group} waiting={waiting} images={images}
        pending={pending} prompt={selected ? promptDrafts[selected] ?? '' : ''} suggestion={suggestion}
        starterSuggestion={group ? remote?.groupSuggestions?.find(item => item.targetId === group.id) : undefined}
        onApplyStarterPrompt={applyPrompt}
        generation={selectedRun} generationObservedAt={generation?.observedAt} reconnecting={editor.reconnecting} dependencyName={dependencyName}
        onLayer={updateLayer} onGroup={updateGroup} onGroupShift={shiftGroup} onEndEdit={editor.endEditSession}
        onMove={move} onDetach={() => { if (layer) change(current => detachLayer(current, layer.id)) }}
        onSelect={selectLayer} onRemove={removeSelection} onVisibility={id => change(current => toggleLayerVisibility(current, id))}
        onEditPending={() => {
          if (waiting && change(current => makePendingLayerEditable(current, waiting))) {
            setPlaying(false)
            setFrame(waiting.start)
          }
        }} onRetry={retryPrompt}
        onPromptChange={value => { if (selected) setPromptDrafts(drafts => ({ ...drafts, [selected]: value })) }} onSendPrompt={sendLayerPrompt}
        onAcceptSuggestion={accepting} onCopySuggestion={copySuggestion}
        onImage={file => {
          const id = layer?.id
          if (id) void perform(async () => {
            const assetId = await uploadImage(file)
            if (editor.current()?.layers.find(item => item.id === id)?.kind === 'image') updateLayer(id, { assetId })
          })
        }} busy={busy} generationEnabled={generationEnabled} />}
    </div>
    {stylesOpen && <StyleBrowser output={output} images={images} targets={[
      ...(scene?.layers.filter(item => item.kind !== 'effect' && item.kind !== 'sound').map(item => ({ id: item.id, name: item.name, kind: item.kind })) ?? []),
      ...(scene?.groups.map(item => ({ id: item.id, name: item.name, kind: 'group' as const })) ?? []),
    ]} returnFocus={styleOpener} onChoose={onStyle} onInsert={insert} onClose={() => setStylesOpen(false)} />}
  </div>
}
