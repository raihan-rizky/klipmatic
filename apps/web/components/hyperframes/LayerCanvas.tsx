'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { createLayerCanvasRenderer } from '../../../../packages/hyperframes/src/layer-canvas'
import { prepareLayerCanvasMedia, type LayerCanvasMedia } from '../../../../packages/hyperframes/src/layer-canvas-media'
import LayerCanvasSelection, { type CanvasSelectionProps } from './LayerCanvasSelection'
import { applyCanvasChange, type CanvasChange } from '../../../../packages/hyperframes/src/canvas-transform'
import type { LayerTimingOverride } from '../../../../packages/hyperframes/src/layer-runtime'
import type { Composition } from '../../../../packages/hyperframes/src/layers'

export default function LayerCanvas({ scene, images, frame, timing, onTextReview, interaction, displayScene = scene }: {
  interaction?: Omit<CanvasSelectionProps, 'scene' | 'images' | 'frame' | 'onPreview'>; displayScene?: Composition
  scene: Composition; images: Record<string, string>; frame: number; timing?: LayerTimingOverride; onTextReview?: (ids: string[]) => void
}) {
  const root = useRef<HTMLCanvasElement>(null)
  const liveMedia = useRef<LayerCanvasMedia | undefined>(undefined)
  const [, setPaintEpoch] = useState(0)
  const refresh = useRef<(() => void) | null>(null)
  const [change, setChange] = useState<CanvasChange | null>(null)
  const editable = !!interaction
  const shown = useMemo(() => editable && change ? applyCanvasChange(displayScene, change) : displayScene, [displayScene, change, editable])
  const current = useRef({ frame, timing, shown })
  current.current = { frame, timing, shown }
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (typeof CanvasRenderingContext2D === 'undefined') return
    const context = root.current?.getContext('2d')
    if (!context) return
    const abort = new AbortController()
    let media: LayerCanvasMedia | undefined
    let renderer: ReturnType<typeof createLayerCanvasRenderer> | undefined
    let drawnScene: Composition | undefined
    let painting = false
    let version = 0
    const report = (cause: unknown) => { if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : 'Preview unavailable.') }
    async function paint() {
      if (!media || painting) return
      painting = true
      let drawn = -1
      try {
        while (!abort.signal.aborted && drawn !== version) {
          const next = version
          const { frame, timing, shown } = current.current
          await media.prepareFrame(frame, timing, shown)
          if (!abort.signal.aborted && next === version) {
            if (!renderer || drawnScene !== shown) {
              renderer?.dispose()
              renderer = createLayerCanvasRenderer(context!, shown, media)
              drawnScene = shown
              onTextReview?.(renderer.textReviewIds())
            }
            renderer.draw(frame, timing)
            if (liveMedia.current !== media) { liveMedia.current = media; setPaintEpoch(n => n + 1) }
          }
          drawn = next
        }
      } catch (cause) { report(cause) }
      finally { painting = false }
    }
    refresh.current = () => { version++; void paint() }
    setError(null)
    void prepareLayerCanvasMedia(scene, images, abort.signal).then(prepared => {
      if (abort.signal.aborted) { prepared.dispose(); return }
      media = prepared
      void paint()
    }).catch(report)
    return () => { abort.abort(); media?.dispose(); renderer?.dispose(); liveMedia.current = undefined; refresh.current = null }
  }, [scene, images, onTextReview])

  useEffect(() => { refresh.current?.() }, [frame, timing, shown])
  return <div className="relative w-full overflow-hidden bg-background" style={{ aspectRatio: scene.output.width / scene.output.height }}>
    <canvas ref={root} aria-label="Composition preview" className="block h-auto w-full" width={scene.output.width} height={scene.output.height} />
    {interaction && <LayerCanvasSelection imageReady={id => !!liveMedia.current?.image(id)} {...interaction} scene={scene} images={images} frame={frame} onPreview={setChange} />}
    {error && <p role="status" className="absolute inset-x-0 bottom-0 bg-background p-2">{error}</p>}
  </div>
}
