'use client'

import { AudioWaveform, Play } from 'lucide-react'
import type { TimeRange } from '@klipmatic/engine'
import type { usePauseReview } from './usePauseReview'
import styles from './clipWorkspace.module.css'

export function PauseReviewPanel({ review, onPreview, onCut, disabled }: {
  review: ReturnType<typeof usePauseReview>; onPreview: (range: TimeRange) => void
  onCut: (ranges: TimeRange[]) => boolean; disabled: boolean
}) {
  const selected = review.pauses.filter(pause => pause.selected)
  const duration = selected.reduce((sum, pause) => sum + pause.end - pause.start, 0)
  return <details className={styles.pausePanel}>
    <summary><AudioWaveform size={16} /> Jeda suara</summary>
    <div className={styles.pauseSettings}>
      {review.audioTracks.length > 1 && <label>Track audio
        <select value={review.trackId} onChange={event => review.setTrackId(event.target.value)}>
          <option value="">Audio utama</option>{review.audioTracks.map(track => <option key={track.id} value={track.id}>{track.name}</option>)}
        </select>
      </label>}
      {([
        ['thresholdDb', 'Ambang senyap', [-50, -44, -38, -32, -26], ' dB'],
        ['minimum', 'Jeda minimum', [.35, .5, .65, 1, 1.5, 2], ' dtk'],
        ['keep', 'Sisakan jeda', [.1, .2, .3, .4], ' dtk'],
      ] as const).map(([field, label, values, unit]) => <label key={field}>{label}
        <select value={review.settings[field]} onChange={event => review.setSettings({ ...review.settings, [field]: Number(event.target.value) })}>
          {values.map(value => <option key={value} value={value}>{value}{unit}</option>)}
        </select>
      </label>)}
      <button type="button" className={styles.reviewAction} onClick={() => void review.analyze()}
        disabled={review.busy || disabled}>{review.busy ? 'Memindai…' : 'Cari jeda'}</button>
    </div>
    {review.message && <p role="status">{review.message}</p>}
    {review.pauses.length > 0 && <>
      <ul>{review.pauses.map((pause, index) => <li key={pause.clipId + '/' + pause.start}>
        <label><input type="checkbox" checked={pause.selected} onChange={() => review.toggle(index)} />
          <span>{pause.start.toFixed(2)}–{pause.end.toFixed(2)} dtk{pause.wholeClip && <small className="block text-muted">Klip senyap penuh</small>}</span></label>
        <button type="button" title="Dengarkan jeda" aria-label={'Dengarkan jeda ' + pause.start.toFixed(2)}
          onClick={() => onPreview(pause)}><Play size={14} /></button>
      </li>)}</ul>
      <button type="button" className={styles.reviewAction} disabled={!selected.length || disabled}
        onClick={() => onCut(selected)}>Pendekkan {duration.toFixed(2)} dtk</button>
    </>}
  </details>
}
