'use client'

import { useEffect, useState } from 'react'
import type { GenerationStage, LayerGenerationRun, LayerGenerationSlot } from '@/lib/hyperframes/generationProgress'
import styles from './layerEditor.module.css'

export const generationLabels: Record<GenerationStage, string> = {
  queued: 'Queued', starting: 'Starting worker', preparing_media: 'Preparing media',
  waiting_for_ai: 'Waiting for AI', receiving_ai: 'Receiving AI response', generating_layers: 'Generating layers',
  completed: 'Generation complete', failed: 'Generation needs attention', superseded: 'Superseded',
}

const slotLabels: Record<LayerGenerationSlot['state'], string> = {
  pending: 'Pending', ready: 'Ready', failed: 'Failed', skipped: 'Skipped',
}
const skipNotes: Record<NonNullable<LayerGenerationSlot['reason']>, string> = {
  manual_takeover: 'This layer was taken over manually.',
  group_removed: 'The style group was removed.',
  layer_removed: 'The layer was removed.',
  superseded: 'A newer prompt replaced this request.',
}

function useRunClock(observedAt: string | undefined, running: boolean) {
  const [now, setNow] = useState(() => observedAt ? Date.parse(observedAt) : Date.now())
  useEffect(() => {
    const started = performance.now()
    const serverTime = observedAt ? Date.parse(observedAt) : Date.now()
    setNow(serverTime)
    if (!running) return
    const interval = window.setInterval(() => setNow(serverTime + performance.now() - started), 1000)
    return () => window.clearInterval(interval)
  }, [observedAt, running])
  return now
}

function runTime(run: LayerGenerationRun, now: number, reconnecting: boolean) {
  const end = run.finishedAt ? Date.parse(run.finishedAt) : now
  const seconds = Math.max(0, Math.floor((end - Date.parse(run.queuedAt)) / 1000))
  const minutes = Math.floor(seconds / 60)
  const elapsed = (minutes ? minutes + 'm ' + seconds % 60 : seconds) + (run.finishedAt ? ' s total' : ' s elapsed')
  const remaining = reconnecting || !run.eta || run.finishedAt ? null : Date.parse(run.eta.upperAt) - now
  const slow = remaining !== null && remaining <= 0
  const lower = run.eta ? Math.max(0, Math.floor((Date.parse(run.eta.lowerAt) - now) / 5000) * 5) : 0
  const upper = remaining !== null && remaining > 0 ? Math.ceil(remaining / 5000) * 5 : 0
  const since = Math.max(0, Math.floor((end - Date.parse(run.lastProgressAt ?? run.stageAt)) / 1000))
  return {
    elapsed,
    since: !run.finishedAt && since >= 10 ? 'Last update ' + since + ' s ago' : null,
    estimate: upper ? 'About ' + (lower && lower < upper ? lower + '–' : '') + upper + ' s left' : null,
    title: reconnecting ? 'Reconnecting' : slow ? 'Taking longer than usual' : generationLabels[run.stage],
    slow,
  }
}

export function LayerGenerationStrip({ run, reconnecting, observedAt, layerNames, selectedId, availability, onSelectSlot, onRetry }: {
  run: LayerGenerationRun | null
  reconnecting: boolean
  observedAt?: string
  layerNames: Record<string, string>
  selectedId: string | null
  availability?: React.ReactNode
  onSelectSlot: (id: string) => void
  onRetry: (id: string) => void
}) {
  const [detail, setDetail] = useState<{ runId: string; id: string } | null>(null)
  const now = useRunClock(observedAt, Boolean(run && !run.finishedAt))
  if (!run) return reconnecting ? <p className={styles.generationReconnect} role="status">Reconnecting</p> : null
  const time = runTime(run, now, reconnecting)
  const slots = run.slots
  const location = detail?.runId === run.runId ? slots?.find(slot => slot.id === detail.id) : undefined
  const failed = slots?.filter(slot => slot.state === 'failed').length ?? 0
  const skipped = slots?.filter(slot => slot.state === 'skipped').length ?? 0
  const count = slots && run.readyCount + ' of ' + slots.length + ' layers ready'
  const summary = [count, skipped ? skipped + ' skipped' : null, failed ? failed + ' failed' : null].filter(Boolean).join(' · ')
  return <section className={styles.generationStrip} data-stage={time.slow ? 'slow' : run.stage} aria-label="Generation progress">
    <div className={styles.generationLabel}>
      <strong>{time.title}</strong>
      {run.stage === 'queued' && availability}
      {run.retryable && <button className={styles.button} type="button" onClick={() => onRetry(run.runId)}>
        {run.slots ? 'Retry unfinished layers' : 'Retry generation'}
      </button>}
    </div>
    {slots && <div className={styles.generationSummary}>
      <div className={styles.generationMarks} role="group" aria-label="Layers in this generation">
        {slots.map((slot, index) => {
          const label = (layerNames[slot.id] ?? 'Layer ' + (index + 1)) + ', ' + slotLabels[slot.state]
          return <button key={slot.id} type="button" className={styles.generationMark} data-state={slot.state}
            aria-pressed={selectedId === slot.id || location?.id === slot.id} aria-label={label} title={label}
            onClick={() => { setDetail(slot.state === 'skipped' ? { runId: run.runId, id: slot.id } : null); onSelectSlot(slot.id) }} />
        })}
      </div>
      <span>{count}{(skipped > 0 || failed > 0) && <small>{skipped > 0 ? ' · ' + skipped + ' skipped' : ''}{failed > 0 ? ' · ' + failed + ' failed' : ''}</small>}</span>
      {location?.reason && <p className={styles.generationDetail}>{skipNotes[location.reason]}</p>}
    </div>}
    <div className={styles.generationTime}><strong>{time.elapsed}</strong>{time.estimate && <span>{time.estimate}</span>}
      {time.since && <span>{time.since}</span>}</div>
    <p role="status" className={styles.generationAnnouncement}>{[time.title, summary].filter(Boolean).join('. ')}</p>
  </section>
}

export function LayerRunStatus({ run, reconnecting, observedAt, ready, onRetry }: {
  run: LayerGenerationRun; reconnecting: boolean; observedAt?: string; ready: boolean; onRetry: (id: string) => void
}) {
  const now = useRunClock(observedAt, !run.finishedAt)
  const time = runTime(run, now, reconnecting)
  return <div className={styles.layerRunStatus}>
    <span role="status">{time.title}{ready && !run.finishedAt ? ' · You can keep editing' : ''}</span>
    <small>{[time.elapsed, time.estimate, time.since].filter(Boolean).join(' · ')}</small>
    {run.retryable && <button type="button" className={styles.inlineAction} onClick={() => onRetry(run.runId)}>Retry</button>}
  </div>
}
