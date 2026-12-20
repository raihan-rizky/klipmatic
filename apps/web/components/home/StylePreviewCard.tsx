import { ArrowUpRight, Pause, Play } from 'lucide-react'
import type { StyleStarter } from '@klipmatic/hyperframes/catalogue'
import { StyleSample } from '../hyperframes/StyleSample'
import layout from './home.module.css'
import sample from './stylePreview.module.css'

export type SamplePlayback = 'playing' | 'paused'

export function StylePreviewCard({ starter, slot, duplicate, ready, playback, onToggle }: {
  starter: StyleStarter
  slot: number
  duplicate: boolean
  ready: boolean
  playback?: SamplePlayback
  onToggle: (slot: number) => void
}) {
  const playing = playback === 'playing'
  const action = playing ? 'Jeda' : playback === 'paused' ? 'Lanjutkan' : 'Putar'
  return <div className={layout.styleCard} data-reel-card={slot} aria-hidden={duplicate || undefined}>
    <div className={sample.screen} data-preview={playback} data-motion={playback && starter.shape}>
      <StyleSample starter={starter} ratio={1.55} compact />
      <button type="button" className={sample.previewButton} aria-label={action + ' pratinjau ' + starter.name}
        tabIndex={duplicate ? -1 : 0} disabled={!ready} onClick={() => onToggle(slot)}>
        <span className={sample.playTag} aria-hidden="true">
          {playing ? <Pause /> : <Play />} {action}
        </span>
      </button>
      {playback && <span aria-hidden="true" className={sample.progress} />}
    </div>
    <a className={layout.styleMeta} data-slot={slot} href={'/editor?starter=' + encodeURIComponent(starter.id)}
      aria-label={'Buka editor dengan gaya ' + starter.name} tabIndex={duplicate ? -1 : 0} draggable={false}>
      <span className={layout.styleName}><strong>{starter.name}</strong><small>{starter.category}</small></span>
      <span className={layout.useStyle}>Pakai gaya <ArrowUpRight aria-hidden="true" /></span>
    </a>
  </div>
}
