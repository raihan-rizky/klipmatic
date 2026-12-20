import accents from '../assets/graphic-accents.json'
import type { OutputSettings } from './contracts'
import { parseDrawing, parseTransformKeys } from './layer-art'
import { makeLayer, type ShapeLayer } from './layers'

export type GraphicAccent = keyof typeof accents
export const GRAPHIC_ACCENTS = Object.entries(accents).map(([id, preset]) => ({ id: id as GraphicAccent, name: preset.name }))

export function makeGraphicAccent(style: GraphicAccent, id: string, frame: number, end: number,
  output: OutputSettings, color: string): ShapeLayer {
  const preset = accents[style]
  const unit = Math.min(output.width, output.height)
  const width = preset.width * unit / output.width
  const height = preset.height * unit / output.height
  return {
    ...makeLayer('shape', id, frame, Math.min(end, frame + Math.round(output.fps * preset.seconds))),
    name: preset.name, color, x: .5 - width / 2, y: .4 - height / 2, width, height,
    drawing: parseDrawing(preset.drawing),
    ...(end - frame >= 3 && { keyframes: parseTransformKeys(preset.keyframes), easing: 'smooth' as const }),
  }
}
