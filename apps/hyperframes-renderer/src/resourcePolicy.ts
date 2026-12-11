import { scopedResourcePolicy } from '../../../packages/hyperframes/src/resourcePolicy'

export function createResourcePolicy(origin: string, prefix: string, paths: ReadonlySet<string>): (url: string) => boolean {
  const base = new URL(origin)
  if (base.protocol !== 'http:' || base.hostname !== '127.0.0.1' || !/^\/bundle\/[a-zA-Z0-9-]+\/$/.test(prefix)) throw new Error('Invalid renderer resource origin.')
  return scopedResourcePolicy(origin, prefix, paths)
}
