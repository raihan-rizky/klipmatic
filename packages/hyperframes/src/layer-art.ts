export type TransformKey = [at: number, x: number, y: number, scale: number, rotation: number, opacity: number, reveal: number]
export const LAYER_EASINGS = ['linear', 'smooth', 'ease-out', 'step'] as const
export type LayerEasing = typeof LAYER_EASINGS[number]

export type PathCommand =
  | ['M' | 'L', number, number]
  | ['Q', number, number, number, number]
  | ['C', number, number, number, number, number, number]
  | ['Z']

export interface VectorPath {
  commands: PathCommand[]
  color?: string
  stroke: number
}

export const LINK_STYLES = ['line', 'arrow', 'curve', 'measure'] as const
export interface ArtLink {
  from: string
  to: string
  style: typeof LINK_STYLES[number]
}

const invalid = () => new Error('The vector layer or its keyframes are invalid.')

function range(value: unknown, minimum: number, maximum: number) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) throw invalid()
  return value
}

export function parseTransformKeys(input: unknown): TransformKey[] {
  if (!Array.isArray(input) || input.length < 2 || input.length > 8) throw invalid()
  const keys = input.map((key): TransformKey => {
    if (!Array.isArray(key) || key.length !== 7 || !Number.isInteger(key[0])) throw invalid()
    return [range(key[0], 0, 100), range(key[1], -.8, .8), range(key[2], -.8, .8), range(key[3], .1, 3),
      range(key[4], -360, 360), range(key[5], 0, 1), range(key[6], 0, 1)]
  })
  if (keys[0]![0] !== 0 || keys.at(-1)![0] !== 100 || keys.some((key, i) => i > 0 && key[0] <= keys[i - 1]![0])) throw invalid()
  return keys
}

function command(input: unknown): PathCommand {
  if (!Array.isArray(input)) throw invalid()
  const [type, ...coords] = input
  const lengths = new Map([['M', 2], ['L', 2], ['Q', 4], ['C', 6], ['Z', 0]])
  if (!lengths.has(type) || coords.length !== lengths.get(type)) throw invalid()
  return [type, ...coords.map(value => range(value, 0, 1))] as PathCommand
}

export function parseDrawing(input: unknown): VectorPath[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > 48) throw invalid()
  return input.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item) || !Array.isArray(item.commands) ||
        item.commands.length < 2 || item.commands.length > 48) throw invalid()
    const commands = item.commands.map(command)
    if (commands[0]![0] !== 'M' || commands.every((part: PathCommand) => part[0] === 'M' || part[0] === 'Z')) throw invalid()
    if (item.color !== undefined && (typeof item.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(item.color))) throw invalid()
    return { commands, stroke: range(item.stroke, 0, .25), ...(item.color === undefined ? {} : { color: item.color.toLowerCase() }) }
  })
}
