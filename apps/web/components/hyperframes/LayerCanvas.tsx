'use client'

import { useEffect, useRef, useState } from 'react'
import { createLayerCanvasRenderer } from '../../../../packages/hyperframes/src/layer-canvas'
import { prepareLayerCanvasMedia, type LayerCanvasMedia } from '../../../../packages/hyperframes/src/layer-canvas-media'
import type { LayerTiming } from '../../../../packages/hyperframes/src/layer-runtime'
import type { Composition } from '../../../../packages/hyperframes/src/layers'

export default function LayerCanvas({ scene, images, frame, timing }: { scene: Composition; images: Record<string, string>; frame: number; timing?: LayerTiming }) {
  const root = useRef<HTMLCanvasElement>(null)
  const refresh = useRef<(() => void) | null>(null)
  const current = useRef({ frame, timing })
  current.current = { frame, timing }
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
          const { frame, timing } = current.current
          await media.prepareFrame(frame, timing)
          if (!abort.signal.aborted && next === version) renderer.draw(frame, timing)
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
      renderer = createLayerCanvasRenderer(context, scene, media)
      void paint()
    }).catch(report)
    return () => { abort.abort(); media?.dispose(); renderer?.dispose(); refresh.current = null }
  }, [scene, images])

  useEffect(() => { refresh.current?.() }, [frame, timing])
  return <div className="relative w-full overflow-hidden bg-background" style={{ aspectRatio: scene.output.width / scene.output.height }}>
    <canvas ref={root} aria-label="Composition preview" className="block h-auto w-full" width={scene.output.width} height={scene.output.height} />
    {error && <p role="status" className="absolute inset-x-0 bottom-0 bg-background p-2">{error}</p>}
  </div>
}
