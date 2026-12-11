import type { BundleAsset, OutputSettings, SourceBundle } from './contracts'

export class BundleError extends Error {
  readonly code = 'BUNDLE_INVALID'
  constructor(message: string) {
    super(message)
    this.name = 'BundleError'
  }
}

function record(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BundleError('Expected an object.')
  return input as Record<string, unknown>
}

export function isSafeRelativePath(path: string): boolean {
  if (path.length > 180 || !/^[a-zA-Z0-9_/-]+(?:\.[a-zA-Z0-9_-]+)+$/.test(path)) return false
  const parts = path.split('/')
  return parts.length <= 5 && parts.every(part => part.length > 0 && part !== '.' && part !== '..' && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))
}

export function validateOutput(input: unknown): OutputSettings {
  const value = record(input)
  const dimensions = `${value.width}x${value.height}`
  if (typeof value.width !== 'number' || typeof value.height !== 'number' || !['1080x1920', '1920x1080', '1080x1080'].includes(dimensions)) throw new BundleError('Choose portrait, landscape, or square output.')
  if (value.fps !== 30 || ![10, 15, 30].includes(value.duration as number)) throw new BundleError('Output requires 30fps and a 10, 15, or 30 second duration.')
  return { width: value.width, height: value.height, fps: 30, duration: value.duration as OutputSettings['duration'] }
}

function asset(input: unknown): BundleAsset {
  const value = record(input)
  if (typeof value.path !== 'string' || !isSafeRelativePath(value.path) || !/^assets\/[a-zA-Z0-9_/-]+\.(png|jpe?g|webp)$/.test(value.path)) throw new BundleError('Invalid image asset path.')
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(value.mimeType as string)) throw new BundleError('Only PNG, JPEG, and WebP inputs are supported.')
  if (typeof value.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.sha256)) throw new BundleError('Image checksum is missing or invalid.')
  if (typeof value.base64 !== 'string' || value.base64.length > 14 * 1024 * 1024 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value.base64)) throw new BundleError('Invalid encoded image.')
  const bytes = value.base64.length / 4 * 3 - (value.base64.endsWith('==') ? 2 : value.base64.endsWith('=') ? 1 : 0)
  if (bytes === 0 || bytes > 10 * 1024 * 1024) throw new BundleError('Each image must be at most 10 MiB.')
  return { path: value.path, mimeType: value.mimeType as BundleAsset['mimeType'], sha256: value.sha256, base64: value.base64 }
}

export function validateBundle(input: unknown): SourceBundle {
  const value = record(input)
  if (value.version !== 1) throw new BundleError('Unsupported composition bundle version.')
  const output = validateOutput(value.output)
  const source = record(value.files)
  const entries = Object.entries(source)
  if (entries.length === 0 || entries.length > 24 || typeof source['index.html'] !== 'string') throw new BundleError('A composition requires index.html and at most 24 source files.')
  const paths = new Set<string>()
  const files: Record<string, string> = Object.create(null)
  let bytes = 0
  let scenes = 0
  for (const [path, content] of entries) {
    if (!isSafeRelativePath(path) || !(path === 'index.html' || /^compositions\/.+\.html$/.test(path) || /^styles\/.+\.css$/.test(path) || /^scripts\/.+\.js$/.test(path))) throw new BundleError('Unsupported source file path.')
    if (paths.has(path.toLowerCase())) throw new BundleError('Source filenames must be unique across platforms.')
    paths.add(path.toLowerCase())
    if (typeof content !== 'string' || content.length > 256 * 1024) throw new BundleError('Invalid source content or source budget exceeded.')
    bytes += new TextEncoder().encode(content).length
    if (bytes > 256 * 1024) throw new BundleError('Generated source exceeds 256 KiB.')
    if (path.startsWith('compositions/')) scenes++
    files[path] = content
  }
  if (scenes > 8) throw new BundleError('A composition can contain at most eight scenes.')
  if (!Array.isArray(value.assets) || value.assets.length > 5) throw new BundleError('A composition can use at most five images.')
  const assets = value.assets.map(asset)
  for (const item of assets) {
    if (paths.has(item.path.toLowerCase())) throw new BundleError('Asset filenames must be unique across platforms.')
    paths.add(item.path.toLowerCase())
  }
  return { version: 1, files, assets, output }
}
