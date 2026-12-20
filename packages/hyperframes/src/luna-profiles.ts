import catalogue from '../assets/luna-profiles.json'
import type { LayerEasing } from './layer-art'

export interface LunaProfile {
  id: string
  name: string
  category: string
  sourceId?: string
  framing: 'overview' | 'detail' | 'split' | 'vertical' | 'tracking' | 'grid' | 'inset'
  rhythm: 'hold' | 'steps' | 'build' | 'rapid' | 'trace' | 'compare' | 'flow'
  easing: LayerEasing
  captionAlign: 'left' | 'center' | 'right'
  background: string
  ink: string
  direction: string
}

const profiles = catalogue.profiles as LunaProfile[]
const profilesById = new Map(profiles.map(profile => [profile.id, profile]))
export const LUNA_PROFILE_VERSION = catalogue.version
export const CATALOG_PROFILES = profiles.filter(profile => profile.sourceId !== undefined)

export function findLunaProfile(id: unknown): LunaProfile | undefined {
  return typeof id === 'string' ? profilesById.get(id) : undefined
}
