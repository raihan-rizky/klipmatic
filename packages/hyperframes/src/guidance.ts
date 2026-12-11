import guidance from '../assets/guidance.json'

export function getGuidance(id: string): string {
  if (!Object.hasOwn(guidance, id)) throw new Error('Unknown style guidance.')
  return guidance[id as keyof typeof guidance]
}
