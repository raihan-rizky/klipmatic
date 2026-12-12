import data from './catalogue-data.json'

export interface StyleStarter {
  id: string
  name: string
  category: string
  description: string
  display: string
  weight: number
  shape: string
  sample: string[]
  palette: string[]
  fonts: string[]
  source: string
  version: string
  guidanceHash: string
}

export const STARTERS: readonly StyleStarter[] = Object.freeze(data)
export const FEATURED_STARTERS = ['blockframe', 'editorial-forest', 'cobalt-grid', 'daisy-days'] as const

export function getStarter(id: string | null): StyleStarter | null {
  if (id === null) return null
  const starter = STARTERS.find(item => item.id === id)
  if (!starter) throw new Error('Unknown style starter.')
  return starter
}
