'use client'

import dynamic from 'next/dynamic'
import { useMemo, useRef, useState } from 'react'
import type { EditSpecV3 } from '@klipmatic/engine'
import { BUILTIN_MEDIA, getBuiltInAsset } from '@/lib/builtinMedia'
import type { ResolvedMediaAsset } from '@/lib/clipTypes'
import { createClipLayerCommand, type ClipLayerChoice, type ClipLayerCommand } from '@/lib/clipTimelineLayers'
import { AddLayerForm } from '../hyperframes/AddLayerForm'
import { useBalance } from '../hyperframes/Allowance'
import styles from '../hyperframes/layerEditor.module.css'

const LayerStyleBrowser = dynamic(() => import('../hyperframes/LayerStyleBrowser'), { ssr: false })

export function ClipTimelineLayerActions({ spec, playhead, assets, disabled, onInsert }: {
  spec: EditSpecV3
  playhead: number
  assets: ResolvedMediaAsset[]
  disabled: boolean
  onInsert: (command: ClipLayerCommand) => boolean
}) {
  const { balance } = useBalance()
  const [showStyles, setShowStyles] = useState(false)
  const [error, setError] = useState('')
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
      onImage={insertMedia} onSound={insertMedia} />
    {error && <p role="alert" className={styles.clipLayerError}>{error}</p>}
    {showStyles && <LayerStyleBrowser output={output} standalone images={imageUrls}
      returnFocus={styleOpener} onClose={() => setShowStyles(false)}
      onInsert={(id, presentation, { assetId }) => {
        if (id === 'image' && assetId) insertMedia(assetId)
        else insert({ kind: 'style', id, presentation })
      }} />}
  </>
}
