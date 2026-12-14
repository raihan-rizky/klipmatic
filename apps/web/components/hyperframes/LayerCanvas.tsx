'use client'

import { useEffect, useLayoutEffect, useRef } from 'react'
import { mountComposition, type LayerTiming } from '../../../../packages/hyperframes/src/layer-runtime'
import type { Composition } from '../../../../packages/hyperframes/src/layers'

export default function LayerCanvas({ scene, images, frame, timing }: { scene: Composition; images: Record<string, string>; frame: number; timing?: LayerTiming }) {
  const wrapper = useRef<HTMLDivElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const player = useRef<ReturnType<typeof mountComposition> | null>(null)
  const current = useRef({ frame, timing })
  current.current = { frame, timing }

  useLayoutEffect(() => {
    const host = root.current
    const bounds = wrapper.current
    if (!host || !bounds) return
    player.current = mountComposition(host, scene, images)
    const fit = () => { host.style.transform = 'scale(' + bounds.clientWidth / scene.output.width + ')' }
    player.current.seek(current.current.frame, current.current.timing)
    fit()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit)
    observer?.observe(bounds)
    return () => { observer?.disconnect(); player.current = null }
  }, [scene, images])

  useEffect(() => { player.current?.seek(frame, timing) }, [frame, timing])
  return <div ref={wrapper} className="relative w-full overflow-hidden bg-background" style={{ aspectRatio: scene.output.width / scene.output.height }}>
    <div ref={root} className="absolute left-0 top-0 origin-top-left" />
  </div>
}
