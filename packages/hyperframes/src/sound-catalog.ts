import originals from '../assets/original-sounds.json'
import kenney from '../assets/kenney-sounds.json'

export interface SoundEffect {
  id: string
  name: string
  group: string
  category: string
  url: string
  duration: number
  license: 'Klipmatic Original' | 'CC0-1.0'
}

export const SOUND_CATALOG: readonly SoundEffect[] = [
  ...originals.map(({ file, ...sound }): SoundEffect => ({
    ...sound, url: `/presets/sfx/${file}`, license: 'Klipmatic Original',
  })),
  ...kenney.sounds.map(({ id, name, group, category, file, duration }): SoundEffect => ({
    id, name, group, category, duration, url: `/presets/sfx/kenney/${file}`, license: 'CC0-1.0',
  })),
]

const sounds = new Map(SOUND_CATALOG.map(sound => [sound.id, sound]))

export function getSoundEffect(id: string): SoundEffect | undefined {
  return sounds.get(id)
}
