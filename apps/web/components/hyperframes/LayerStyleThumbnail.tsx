'use client'

import dynamic from 'next/dynamic'
import { useMemo } from 'react'
import type { OutputSettings } from '../../../../packages/hyperframes/src/contracts'
import { createComposition, makeLayer, type Composition, type Presentation } from '../../../../packages/hyperframes/src/layers'
import { findLayerStyle, insertLayerStyle } from '../../../../packages/hyperframes/src/layer-styles'
import { insertLayerModule } from '../../../../packages/hyperframes/src/layer-modules'
import styles from './layerEditor.module.css'

const Canvas = dynamic(() => import('./LayerCanvas'), { ssr: false })
const sampleImage = '81ad0770-c185-4bbd-8ea5-90a808a1423e'
export const styleSampleImages = { [sampleImage]: '/presets/photos/mountain-morning.webp' }
const thumbnailOutput: OutputSettings = { width: 1920, height: 1080, fps: 30, duration: 10 }

export function createStyleSample(id: string, output: OutputSettings, presentation: Presentation): Composition {
  const style = findLayerStyle(id)
  const base = createComposition(output)
  if (style?.effect) base.layers.push(makeLayer('text', 'sample', 0, output.duration * output.fps))
  const sample = style ? insertLayerStyle(base, id, 'sample-style', 0, presentation, style.effect === 'grain' ? null : 'sample')
    : insertLayerModule(base, id, 'sample-style', 0, presentation)
  return { ...sample, layers: sample.layers.map(layer => layer.kind === 'image' ? { ...layer, assetId: sampleImage } : layer) }
}

export function LayerStyleThumbnail({ id }: { id: string }) {
  const scene = useMemo(() => {
    const sample = createStyleSample(id, thumbnailOutput, 'separate')
    return { ...sample, output: { ...sample.output, width: 320, height: 180 } }
  }, [id])
  return <div className={styles.styleThumbnail} aria-hidden="true">
    <Canvas scene={scene} images={styleSampleImages} frame={findLayerStyle(id)?.effect ? 9 : 42} />
  </div>
}
