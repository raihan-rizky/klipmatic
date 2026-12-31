'use client'

import dynamic from 'next/dynamic'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { EditSpecV3 } from '@klipmatic/engine'
import { BUILTIN_MEDIA, getBuiltInAsset } from '@/lib/builtinMedia'
import type { ResolvedMediaAsset } from '@/lib/clipTypes'
import { CLIP_LAYER_TRACK_PREFIX, CLIP_PROMPT_LAYER_KINDS, createClipLayerCommand, type ClipLayerChoice,
  type ClipLayerCommand } from '@/lib/clipTimelineLayers'
import { AddLayerForm } from '../hyperframes/AddLayerForm'
import { useBalance } from '../hyperframes/Allowance'
import styles from '../hyperframes/layerEditor.module.css'
import workspace from './clipWorkspace.module.css'
import { useClipLayerPrompt } from './useClipLayerPrompt'

const LayerStyleBrowser = dynamic(() => import('../hyperframes/LayerStyleBrowser'), { ssr: false })

export function ClipTimelineLayerActions({ clipId, ownerId, spec, playhead, assets, disabled, generationEnabled, onInsert }: {
  clipId: string
  ownerId?: string
  spec: EditSpecV3
  playhead: number
  assets: ResolvedMediaAsset[]
  disabled: boolean
  generationEnabled: boolean
  onInsert: (command: ClipLayerCommand, focus?: boolean) => boolean
}) {
  const { balance } = useBalance()
  const [showStyles, setShowStyles] = useState(false)
  const [error, setError] = useState('')
  const prompt = useClipLayerPrompt(clipId, ownerId)
  const [placementError, setPlacementError] = useState('')
  const attempted = useRef<string | null>(null)
  const styleOpener = useRef<HTMLButtonElement>(null)
  const output = useMemo(() => {
    const { width, height, frameRate: fps } = spec.output
    return { width, height, fps, duration: 10 as const }
  }, [spec.output])
  const imageAssets = useMemo(() => [...BUILTIN_MEDIA, ...assets]
    .filter(asset => asset.status === 'ready' && asset.mediaType === 'image' && asset.url), [assets])
  const imageNames = Object.fromEntries(imageAssets.map(asset => [asset.id, asset.name]))
  const imageUrls = Object.fromEntries(imageAssets.map(asset => [asset.id, asset.url!]))
  const locked = disabled || balance?.tier.manual === false

  function placeGenerated(time: number, focus: boolean) {
    const { request, ready } = prompt
    if (!request?.receipt || !ready || locked) return
    if (spec.timeline.tracks.some(track => track.id === CLIP_LAYER_TRACK_PREFIX + request.key)) {
      prompt.clear()
      return
    }
    try {
      const command = createClipLayerCommand(spec, time, {
        kind: 'generated', document: ready, layerId: request.receipt.layerId,
      }, request.key)
      if (!onInsert(command, focus)) throw new Error('Hasil layer belum bisa ditambahkan.')
      prompt.clear()
      setPlacementError('')
    } catch (cause) {
      setPlacementError(cause instanceof Error ? cause.message : 'Hasil layer belum bisa ditambahkan.')
    }
  }

  const latestPlacement = useRef(placeGenerated)
  latestPlacement.current = placeGenerated
  useEffect(() => {
    if (!prompt.ready || !prompt.request || locked || attempted.current === prompt.request.key) return
    attempted.current = prompt.request.key
    latestPlacement.current(prompt.request.time, false)
  }, [locked, prompt.ready, prompt.request])

  function insert(choice: ClipLayerChoice) {
    if (locked) return false
    setError('')
    try {
      const command = createClipLayerCommand(spec, playhead, choice, crypto.randomUUID())
      if (onInsert(command)) return true
      setError('The layer could not be added.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The layer could not be added.')
    }
    return false
  }

  function insertMedia(id: string) {
    const builtIn = getBuiltInAsset(id)
    const asset = builtIn ?? assets.find(item => item.id === id)
    if (asset?.status !== 'ready') return false
    return insert({ kind: 'media', id, name: asset.name, transform: builtIn?.defaultTransform })
  }

  return <>
    <button ref={styleOpener} type="button" className={styles.button} disabled={locked} aria-haspopup="dialog"
      onClick={() => { setError(''); setShowStyles(true) }}>Layer styles</button>
    <AddLayerForm images={imageNames} targets={[]} busy={locked} onAdd={(layer, graphic) => layer !== 'image' && insert({ kind: 'visual', layer, graphic })}
      onImage={insertMedia} onSound={insertMedia} enabled={generationEnabled}
      promptKinds={CLIP_PROMPT_LAYER_KINDS} promptBusy={prompt.sending || !!prompt.request?.receipt}
      promptPlaceholder="Jelaskan isi, warna, dan posisi layer."
      onPrompt={input => {
        const kind = CLIP_PROMPT_LAYER_KINDS.find(kind => kind === input.kind)
        if (!kind) return Promise.resolve(false)
        if (spec.timeline.duration - playhead < 1 / spec.output.frameRate) {
          setError('Geser playhead sebelum akhir klip untuk menambahkan layer.')
          return Promise.resolve(false)
        }
        setError('')
        setPlacementError('')
        return prompt.generate(kind, input.prompt, playhead)
      }} />
    {error && <p role="alert" className={styles.clipLayerError}>{error}</p>}
    {prompt.request && <div className={workspace.layerPromptStatus}>
      <p role="status">
        {placementError || prompt.error || (prompt.ready ? 'Hasil layer siap disisipkan.' : prompt.failed ? 'Layer gagal dibuat.'
          : prompt.sending || prompt.request.receipt
            ? `Membuat layer di detik ${prompt.request.time.toLocaleString('id-ID', { maximumFractionDigits: 1 })}…`
            : 'Lanjutkan pengiriman prompt.')}
      </p>
      {prompt.ready && <button type="button" className={styles.button} disabled={locked}
        onClick={() => placeGenerated(playhead, true)}>Sisipkan di playhead</button>}
      {!prompt.ready && (prompt.failed || !prompt.request.receipt) && !prompt.sending &&
        <button type="button" className={styles.button} disabled={locked || !generationEnabled}
          onClick={() => void prompt.retry()}>Coba lagi</button>}
      {(prompt.error || prompt.failed || placementError) && !prompt.sending &&
        <button type="button" className={styles.button} onClick={prompt.clear}>Tutup</button>}
    </div>}
    {showStyles && <LayerStyleBrowser output={output} standalone images={imageUrls}
      returnFocus={styleOpener} onClose={() => setShowStyles(false)}
      onInsert={(id, presentation, { assetId }) => {
        if (id === 'image' && assetId) insertMedia(assetId)
        else insert({ kind: 'style', id, presentation })
      }} />}
  </>
}
