import type { ShapeLayer } from '../layers'
import type { SamplePose } from './data'
import type { drawFlatFigure } from './flat-figure'
import type { modelGeometry } from './geometry'
import type { paintingStudio } from './painting'
import type { modelWorld } from './model-world'

export function referencePainter(figure: typeof drawFlatFigure, geometry: typeof modelGeometry, world: typeof modelWorld, studio: typeof paintingStudio) {
  let volume: ReturnType<typeof modelWorld> | undefined
  const sample: SamplePose = (part, progress, duration) => {
    if (part.poseFps && duration > 0 && progress < 1) {
      const steps = part.poseFps * duration
      progress = Math.floor(progress * steps + 1e-8) / steps
    }
    const [a, b] = part.window ?? [0,100]
    const t = Math.max(0,Math.min(1,(progress*100-a)/(b-a)))
    const ease = (u: number) => part.interpolation === 'hold' ? Number(u >= 1)
      : part.interpolation === 'linear' ? u : u*u*(3-2*u)
    const stops = part.travel
    if (!stops) return ease(t)
    for (let i=1; i<stops.length; i++) {
      const [t0,y0] = stops[i-1]!, [t1,y1] = stops[i]!
      if (t*100 <= t1) return y0 + (y1-y0)*ease((t*100-t0)/(t1-t0))
    }
    return stops[stops.length-1]![1]
  }
  const paint = studio?.(sample)
  return {
    draw(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, layer: ShapeLayer,
      width: number, height: number, frame: number, start: number, end: number, fps: number) {
      const seconds = Math.max(0, frame - start) / fps
      const progress = Math.max(0, Math.min(1, (frame-start) / Math.max(1,end-start-1)))
      const duration = Math.max(1,end-start-1) / fps
      if (layer.painting) paint(ctx,layer.painting,width,height,progress,duration)
      if (layer.figure) figure(ctx, layer.figure, width, height, seconds, progress)
      if (layer.model) {
        if (!volume) {
          const surface = 'ownerDocument' in ctx.canvas ? ctx.canvas.ownerDocument.createElement('canvas') : new OffscreenCanvas(1,1)
          volume = world(geometry, surface, sample)
        }
        const scale = Math.min(1,2048/Math.max(width,height))
        const canvas = volume.draw(layer.model, Math.max(1,Math.round(width*scale)), Math.max(1,Math.round(height*scale)), progress,duration)
        ctx.drawImage(canvas,0,0,width,height)
      }
    },
    dispose() { volume?.dispose(); volume = undefined },
  }
}
