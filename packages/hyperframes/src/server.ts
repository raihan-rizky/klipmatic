import { createHash } from 'node:crypto'
import { BundleError, validateBundle } from './bundle'
import type { SourceBundle } from './contracts'

export function sha256(bytes: string | Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export function bundleHash(bundle: SourceBundle): string {
  return sha256(JSON.stringify({
    version: bundle.version,
    output: bundle.output,
    files: Object.fromEntries(Object.entries(bundle.files).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)),
    assets: [...bundle.assets].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
  }))
}

export function verifyBundle(input: unknown): SourceBundle {
  const bundle = validateBundle(input)
  for (const asset of bundle.assets) {
    const bytes = Buffer.from(asset.base64, 'base64')
    if (sha256(bytes) !== asset.sha256) throw new BundleError('Image checksum does not match its bytes.')
    const png = bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
    const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    const webp = bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
    if (!(asset.mimeType === 'image/png' && png || asset.mimeType === 'image/jpeg' && jpeg || asset.mimeType === 'image/webp' && webp)) throw new BundleError('Image content does not match its format.')
  }
  return bundle
}
