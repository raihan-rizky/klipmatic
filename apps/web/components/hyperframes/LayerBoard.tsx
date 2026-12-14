'use client'

import dynamic from 'next/dynamic'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { detachLayer, FRAME_ID, makeLayer, parseComposition, type Composition, type Layer, type LayerGroup, type LayerKind, type Presentation } from '../../../../packages/hyperframes/src/layers'
import { findLayerStyle, insertLayerStyle } from '../../../../packages/hyperframes/src/layer-styles'
import type { HyperframeDraft } from '@/lib/hyperframes/types'
import type { SavedVideo } from '@/lib/hyperframes/exports'
import { WorkerAvailability } from '@/components/WorkerAvailability'
import { uploadMediaAsset } from '../editor/assetUpload'
import { AddLayerForm, type LayerPrompt } from './AddLayerForm'
import { LayerTimeline } from './LayerTimeline'
import { layerCommand, LayerRequestError, layerRequest } from './layerEditorClient'
import { useLayerEditor } from './useLayerEditor'
import styles from './layerEditor.module.css'

const emptyImages: Record<string, string> = {}
const Canvas = dynamic(() => import('./LayerCanvas'), { ssr: false, loading: () => <div className={styles.canvasSkeleton} role="status" aria-label="Memuat pratinjau" /> })
const Inspector = dynamic(() => import('./LayerInspector'), { ssr: false, loading: () => <div className={styles.inspectorSkeleton} role="status" aria-label="Memuat properti" /> })
const StyleBrowser = dynamic(() => import('./LayerStyleBrowser'), { ssr: false })

export type InitialLayerAction = { kind: 'manual'; layer: LayerKind } |
  { kind: 'prompt'; input: LayerPrompt } | { kind: 'preset'; id: string; presentation: Presentation }

export function LayerBoard({ projectId, revisionId, draft, generationEnabled, initialAction, saveGuard, onAction, onStyle, onFork, onSaved }: {
  projectId: string; revisionId: string; draft: HyperframeDraft; generationEnabled: boolean; initialAction?: InitialLayerAction
  saveGuard: RefObject<(() => Promise<void>) | null>
  onAction: () => void; onStyle: (id: string, presentation: Presentation) => void; onFork: (id: string) => void; onSaved: (opener: HTMLButtonElement) => void
}) {
  const editor = useLayerEditor(projectId, revisionId)
  const scene = editor.document
  const remote = editor.remote
  const [selected, setSelected] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(new Set<string>())
  const [frame, setFrame] = useState(0)
  const frameRef = useRef(0)
  frameRef.current = frame
  const [playing, setPlaying] = useState(false)
  const [stylesOpen, setStylesOpen] = useState(false)
  const styleOpener = useRef<HTMLButtonElement>(null)
  const [busy, setBusy] = useState(false)
  const acting = useRef(false)
  const uploadedImages = useRef(new WeakMap<File, string>())
  const [render, setRender] = useState<SavedVideo | { id: string; status: 'queued' } | null>(null)
  const [rendering, setRendering] = useState(false)
  const didInitialAction = useRef(false)
  const images = remote?.images ?? emptyImages
  const duration = (scene?.output ?? draft.output).duration
  const fps = 30
  const limit = duration * fps

  useEffect(() => {
    const flush = editor.flush
    saveGuard.current = flush
    return () => { if (saveGuard.current === flush) saveGuard.current = null }
  }, [editor.flush, saveGuard])

  useEffect(() => {
    if (!playing) return
    const start = performance.now() - frameRef.current * 1000 / fps
    let animation = 0
    const tick = (now: number) => {
      const next = Math.floor((now - start) * fps / 1000)
      if (next >= limit) { setFrame(limit - 1); setPlaying(false); return }
      setFrame(Math.max(0, next))
      animation = requestAnimationFrame(tick)
    }
    animation = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(animation)
  }, [limit, playing])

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
  const setError = (cause: unknown) => editor.setError(cause instanceof LayerRequestError ? cause : new LayerRequestError(cause instanceof Error ? cause.message : 'Perubahan gagal. Coba lagi.'))
  const perform = async (action: () => Promise<void>) => {
    if (acting.current) return false
    acting.current = true
    setBusy(true)
    editor.setError(null)
    try { await action(); return true }
    catch (cause) { setError(cause); return false }
    finally { acting.current = false; setBusy(false) }
  }
  const change = (build: (current: Composition) => Composition) => {
    const current = editor.current()
    if (current) {
      try { editor.edit(parseComposition(build(current))) } catch (cause) { setError(cause) }
    }
  }
  const updateLayer = (newLayer: Layer) => change(current => ({ ...current, layers: current.layers.map(item => item.id === newLayer.id ? newLayer : item) }))
  const updateGroup = (newGroup: LayerGroup) => change(current => ({ ...current, groups: current.groups.map(item => item.id === newGroup.id ? newGroup : item) }))
  const shiftGroup = (start: number) => {
    if (!group) return
    const shift = start - group.start
    change(current => ({
      ...current,
      groups: current.groups.map(item => item.id === group.id ? { ...item, start, end: item.end + shift } : item),
      layers: current.layers.map(item => item.groupId === group.id ? { ...item, start: item.start + shift, end: item.end + shift } : item),
    }))
  }
  const add = (kind: LayerKind) => {
    const fresh = makeLayer(kind, crypto.randomUUID(), frame, limit)
    change(current => ({ ...current, layers: kind === 'background' ? [fresh, ...current.layers] : [...current.layers, fresh] }))
    setSelected(fresh.id)
  }
  const insert = (id: string, presentation: Presentation) => {
    const instance = crypto.randomUUID()
    const chosen = findLayerStyle(id)
    change(current => {
      if (chosen?.effect && chosen.effect !== 'grain' && !selected) {
        const first = current.layers.find(item => chosen.effect === 'rise' || chosen.effect === 'focus' ? item.kind === 'text' : item.kind !== 'effect')
        if (!first) {
          const text = makeLayer('text', crypto.randomUUID(), frame, limit)
          return insertLayerStyle({ ...current, layers: [...current.layers, text] }, id, instance, frame, presentation, text.id)
        }
        return insertLayerStyle(current, id, instance, frame, presentation, first.id)
      }
      const target = current.groups.find(item => item.id === selected) ?? current.layers.find(item => item.id === selected)
      return insertLayerStyle(current, id, instance, frame, presentation, target && (!('kind' in target) || target.kind !== 'effect') ? target.id : null)
    })
    setSelected(instance + (chosen?.effect ? '-effect' : '-style'))
  }
  const prompt = ({ file, ...input }: LayerPrompt) => perform(async () => {
    if (file) {
      input.assetId = uploadedImages.current.get(file) ?? await uploadImage(file)
      uploadedImages.current.set(file, input.assetId)
    }
    await editor.flush()
    const item = await layerCommand<{ layerId: string }>(editor.path + '/prompt', { ...input, frame })
    setSelected(item.layerId)
    await editor.refresh()
  })
  useEffect(() => {
    if (!scene || !initialAction || didInitialAction.current) return
    didInitialAction.current = true
    if (initialAction.kind === 'manual') add(initialAction.layer)
    if (initialAction.kind === 'prompt') void prompt(initialAction.input)
    if (initialAction.kind === 'preset') insert(initialAction.id, initialAction.presentation)
    onAction()
  }, [scene, initialAction]) // The opening action is a single command.

  async function uploadImage(file: File) {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || !file.size || file.size > 10 * 1024 * 1024) {
      throw new LayerRequestError('Gunakan PNG, JPEG, atau WebP hingga 10 MiB.')
    }
    const uploaded = await uploadMediaAsset(projectId, file, () => {})
    const deadline = Date.now() + 60000
    do {
      const response = await layerRequest<{ assets: Array<{ id: string; status: string }> }>('/api/projects/' + projectId + '/assets')
      const status = response.assets.find(item => item.id === uploaded.id)?.status
      if (status === 'failed') throw new LayerRequestError('Gambar gagal diperiksa.')
      if (status === 'ready') {
        await layerRequest(editor.path + '/assets', 'POST', { assetId: uploaded.id })
        await editor.refresh()
        return uploaded.id
      }
      await new Promise(resolve => setTimeout(resolve, 900))
    } while (Date.now() < deadline)
    throw new LayerRequestError('Gambar masih diproses. Coba lagi.')
  }

  function move(direction: number) {
    if (layer?.groupId) change(current => {
      const next = [...current.layers]
      const neighbors = next.filter(item => item.groupId === layer.groupId)
      const other = neighbors[neighbors.findIndex(item => item.id === layer.id) + direction]
      if (!other) return current
      const from = next.findIndex(item => item.id === layer.id)
      const to = next.findIndex(item => item.id === other.id)
      ;[next[from], next[to]] = [next[to]!, next[from]!]
      return { ...current, layers: next }
    })
    else if (group || layer) change(current => {
      const blocks = new Map<string, Layer[]>()
      for (const item of current.layers) {
        const id = item.groupId ?? item.id
        const block = blocks.get(id)
        if (block) block.push(item)
        else blocks.set(id, [item])
      }
      const ids = [...blocks.keys()]
      const index = ids.indexOf((group ?? layer)!.id)
      const neighbor = ids[index + direction]
      if (index < 0 || !neighbor) return current
      ids[index + direction] = ids[index]!
      ids[index] = neighbor
      return { ...current, layers: ids.flatMap(id => blocks.get(id)!) }
    })
  }
  async function renderNow() {
    const snapshot = scene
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
  const promptsPending = remote?.pending.some(item => item.status === 'pending') || remote?.state === 'generating' || remote?.state === 'pending'
  const workerProgress = remote?.workerProgress
  const renderProgress = render && 'workerProgress' in render ? render.workerProgress : undefined
  const expiredLayerRun = workerProgress?.timedOut ? workerProgress.runId : null
  const renderLabel = promptsPending ? 'Render lapisan siap' : 'Render MP4'
  const readyCount = scene?.layers.length ?? 0
  const preview = scene && readyCount > 0
  const suggestions = remote?.suggestions.filter(item => {
    const current = scene?.layers.find(candidate => candidate.id === item.targetId)
    return (item.targetId === selected || !current) &&
      (!item.applied || JSON.stringify(item.layer) !== JSON.stringify(current))
  })

  return <div className={styles.board}>
    <div className={styles.panelTop}>
      <h2>Komposisi</h2>
      <div className={styles.actions}>
        <button ref={styleOpener} type="button" className={styles.button} onClick={() => setStylesOpen(true)}>Gaya lapisan</button>
        <button type="button" className={styles.primary} onClick={() => void renderNow()} disabled={!scene?.layers.some(item => !item.hidden && item.kind !== 'effect') || rendering}>
          {rendering ? 'Menjadwalkan render' : renderLabel}
        </button>
      </div>
    </div>
    {editor.error && <div role="alert" className={styles.error}>
      <p>{editor.error.message}</p>
      {editor.error.code === 'LAYER_CONFLICT'
        ? <div className={styles.actions}><button type="button" className={styles.button} onClick={editor.reload}>Muat versi tersimpan</button><button type="button" className={styles.button} onClick={() => void perform(async () => {
          const result = await layerCommand<{ revisionId: string }>(editor.path + '/fork', { document: editor.current() })
          onFork(result.revisionId)
        })}>Simpan sebagai versi baru</button></div>
        : <button type="button" className={styles.button} onClick={() => {
          editor.setError(null)
          if (editor.dirty) void editor.flush().catch(() => undefined)
          else void editor.refresh()
        }}>Coba lagi</button>}
    </div>}
    {remote?.error && <div role="status" className={styles.status}>
      {remote.error}
      {remote.state === 'failed' && !remote.pending.some(item => item.status === 'failed') && <button type="button" className={styles.button} onClick={() => void perform(async () => {
        await layerCommand(editor.path + '/resume', {})
        await editor.refresh()
      })}>Ulangi generasi</button>}
    </div>}
    {promptsPending && workerProgress && <div className={styles.status}>
      {expiredLayerRun && <><span>Waktu pemrosesan habis.</span>
        <button type="button" className={styles.button} disabled={busy} onClick={() => void perform(async () => {
          await layerCommand(editor.path + '/retry', { runId: expiredLayerRun })
          await editor.refresh()
        })}>Coba lagi</button></>}
      <WorkerAvailability snapshot={workerProgress.availability} />
    </div>}
    {render && <div className={styles.status} role="status">
      {render.status === 'ready' ? <>MP4 siap. <button type="button" className={styles.button} onClick={event => onSaved(event.currentTarget)}>Video tersimpan</button></>
        : render.status === 'failed' || renderProgress?.timedOut ? <>
          {renderProgress?.timedOut ? 'Waktu pemrosesan habis.' : 'Render gagal.'}{' '}
          <button type="button" className={styles.button} disabled={rendering} onClick={() => void retryRender(render.id)}>Coba render lagi</button></>
          : render.status === 'rendering' ? 'Merender MP4' : 'Render dalam antrean'}
      {renderProgress && <WorkerAvailability snapshot={renderProgress.availability} />}
    </div>}
    <div className={styles.editGrid}>
      <div className={styles.previewArea}>
        <div className={styles.previewFrame} style={{ '--frame-ratio': (scene?.output.width ?? draft.output.width) / (scene?.output.height ?? draft.output.height) } as React.CSSProperties}>
          {preview ? <Canvas scene={scene} images={images} frame={frame} />
            : (!scene && !editor.error) || promptsPending ? <div className={styles.canvasSkeleton} role="status" aria-label="Memuat pratinjau lapisan" />
              : <p className={styles.previewEmpty}>{scene ? 'Tambahkan lapisan untuk memulai.' : 'Pratinjau belum tersedia.'}</p>}
        </div>
        <div className={styles.transport}>
          <button type="button" className={styles.button} disabled={!preview} onClick={() => {
            if (!playing && frame >= limit - 1) setFrame(0)
            setPlaying(!playing)
          }}>{playing ? 'Jeda' : 'Putar'}</button>
          <span>{(frame / fps).toFixed(2)} / {duration} dtk</span>
          <span>{editor.saving ? 'Menyimpan' : editor.dirty ? 'Perubahan belum tersimpan' : remote ? 'Tersimpan' : ''}</span>
        </div>
      </div>
      {scene && <Inspector key={selected ?? 'empty'} scene={scene} layer={layer} group={group} images={images}
        onLayer={updateLayer} onGroup={updateGroup} onGroupShift={shiftGroup} pending={remote?.pending ?? []}
        onMove={move} onDetach={() => { if (layer) change(current => detachLayer(current, layer.id)) }}
        onSelect={setSelected}
        onRemove={() => { change(current => ({
          ...current, groups: current.groups.filter(item => item.id !== selected),
          layers: current.layers.filter(item => item.id !== selected && (!group || item.groupId !== selected)),
        })); setSelected(null) }}
        onPrompt={prompt} onImage={file => {
          const id = layer?.id
          if (!id) return
          void perform(async () => {
            const assetId = await uploadImage(file)
            const current = editor.current()?.layers.find(item => item.id === id)
            if (current?.kind === 'image') updateLayer({ ...current, assetId })
          })
        }} busy={busy} generationEnabled={generationEnabled} />}
    </div>
    {suggestions?.map(suggestion => <div key={suggestion.id} className={styles.status}>
      Hasil prompt untuk {suggestion.layer.name} siap.
      <div className={styles.actions}>
        {layer?.id === suggestion.targetId && <button type="button" className={styles.button} onClick={() => updateLayer({ ...suggestion.layer, groupId: layer.groupId })}>Terapkan</button>}
        <button type="button" className={styles.button} onClick={() => {
          const id = crypto.randomUUID()
          change(current => ({ ...current, layers: [...current.layers, { ...suggestion.layer, id, groupId: null }] }))
          setSelected(id)
        }}>Tambahkan sebagai lapisan baru</button>
      </div>
    </div>)}
    <div className={styles.timelineTools}>
      <AddLayerForm images={images} enabled={generationEnabled} busy={busy || !scene} onAdd={add} onPrompt={prompt}
        targets={scene ? [...scene.layers.filter(item => item.kind !== 'effect'), ...scene.groups] : []} />
      {scene && <div className={styles.actions}>
        <button type="button" className={styles.button} disabled={!editor.canUndo} onClick={editor.undo}>Urungkan</button>
        <button type="button" className={styles.button} disabled={!editor.canRedo} onClick={editor.redo}>Ulangi</button>
      </div>}
    </div>
    {scene ? <LayerTimeline scene={scene} pending={remote?.pending ?? []} loading={Boolean(promptsPending)} frame={frame} selected={selected} expanded={expanded} onSelect={setSelected}
      onSeek={next => { setPlaying(false); setFrame(next) }} onExpand={id => setExpanded(old => {
        const next = new Set(old)
        if (next.has(id)) next.delete(id); else next.add(id)
        return next
      })}
      onRetry={runId => { if (FRAME_ID.test(runId)) void perform(async () => {
        await layerCommand(editor.path + '/retry', { runId })
        await editor.refresh()
      }) }} /> : <div className={styles.shelfSkeleton} role="status" aria-label="Memuat timeline" />}
    {stylesOpen && <StyleBrowser output={scene?.output ?? draft.output} returnFocus={styleOpener} onChoose={onStyle} onInsert={insert} onClose={() => setStylesOpen(false)} />}
  </div>
}
