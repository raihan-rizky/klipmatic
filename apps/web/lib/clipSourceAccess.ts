import type { Sql } from 'postgres'
import type { AppUser } from './auth/currentUser'
import { tierFor } from './generation/access'

export async function canReadClipSource(sql: Sql, user: AppUser): Promise<boolean> {
  if (user.operator) return true
  const tier = await tierFor(sql, user.guest)
  return tier.access && (tier.preview || tier.export)
}
