import type { FlatFigure } from './data'

export function drawFlatFigure(context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, figure: FlatFigure,
  width: number, height: number, seconds: number, progress: number): void
