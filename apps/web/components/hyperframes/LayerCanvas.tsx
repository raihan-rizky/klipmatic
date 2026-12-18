'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { createLayerCanvasRenderer } from '../../../../packages/hyperframes/src/layer-canvas'
import { canvasLayerGeometry } from '../../../../packages/hyperframes/src/layer-canvas-geometry'
import { prepareLayerCanvasMedia, type LayerCanvasMedia } from '../../../../packages/hyperframes/src/layer-canvas-media'
import type { LayerPosition, LayerTimingOverride } from '../../../../packages/hyperframes/src/layer-runtime'
import type { Composition } from '../../../../packages/hyperframes/src/layers'
import LayerCanvasSelection from './LayerCanvasSelection'

export default function LayerCanvas({ scene, images, frame, timing, selected, expanded, onSelect, onPause, onPosition, onTextReview }: {
  scene: Composition; images: Record<string, string>; frame: number; timing?: LayerTimingOverride
  selected?: string | null; expanded?: ReadonlySet<string>; onSelect?: (id: string) => void
  onTextReview?: (ids: string[]) => void
  onPause?: () => void; onPosition?: (position: LayerPosition) => void
}) {
  const root = useRef<HTMLCanvasElement>(null)
  const refresh = useRef<(() => void) | null>(null)
  const mediaRef = useRef<LayerCanvasMedia | null>(null)
  const [positionPreview, setPositionPreview] = useState<LayerPosition | null>(null)
  const [mediaEpoch, setMediaEpoch] = useState(0)
  const current = useRef({ frame, timing, position: positionPreview })
  current.current = { frame, timing, position: positionPreview }
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (typeof CanvasRenderingContext2D === 'undefined') return
    const context = root.current?.getContext('2d')
    if (!context) return
    const abort = new AbortController()
    let media: LayerCanvasMedia | undefined
    let renderer: ReturnType<typeof createLayerCanvasRenderer> | undefined
    let painting = false
    let version = 0
    const report = (cause: unknown) => { if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : 'Preview unavailable.') }
    async function paint() {
      if (!media || !renderer || painting) return
      painting = true
      let drawn = -1
      try {
        while (!abort.signal.aborted && drawn !== version) {
          const next = version
          const { frame, timing, position } = current.current
          await media.prepareFrame(frame, timing)
          if (!abort.signal.aborted && next === version) {
            renderer.draw(frame, timing, position ?? undefined)
            setMediaEpoch(epoch => epoch + 1)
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
      mediaRef.current = prepared
      renderer = createLayerCanvasRenderer(context, scene, media)
      onTextReview?.(renderer.textReviewIds())
      void paint()
    }).catch(report)
    return () => { abort.abort(); media?.dispose(); renderer?.dispose(); mediaRef.current = null; refresh.current = null }
  }, [scene, images, onTextReview])

  useEffect(() => { refresh.current?.() }, [frame, timing, positionPreview])
  const geometry = useMemo(() => canvasLayerGeometry(scene, frame, {
    timing, position: positionPreview ?? undefined,
    hasImage: assetId => !!mediaRef.current?.image(assetId),
  }), [scene, frame, timing, positionPreview, mediaEpoch])
  const previewPosition = (position: LayerPosition | null) => setPositionPreview(position)
  const commitPosition = (position: LayerPosition) => { setPositionPreview(null); onPosition?.(position) }
  return <div className="relative w-full overflow-hidden bg-background" style={{ aspectRatio: scene.output.width / scene.output.height }}>
    <canvas ref={root} aria-label="Composition preview" className="block h-auto w-full" width={scene.output.width} height={scene.output.height} />
    {selected !== undefined && <LayerCanvasSelection scene={scene} geometry={geometry} selected={selected} expanded={expanded}
      frame={frame} onSelect={onSelect} onPause={onPause} onPreviewPosition={previewPosition} onPosition={commitPosition} />}
    {error && <p role="status" className="absolute inset-x-0 bottom-0 bg-background p-2">{error}</p>}
  </div>
}
