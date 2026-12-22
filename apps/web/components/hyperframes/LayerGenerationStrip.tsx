'use client'
import { PersonalVideoButton } from './PersonalVideoButton'

import { useEffect, useState } from 'react'
import type { GenerationStage, LayerGenerationRun, LayerGenerationSlot } from '@/lib/hyperframes/generationProgress'
import styles from './layerEditor.module.css'

export const generationLabels: Record<GenerationStage, string> = {
  queued: 'Queued', starting: 'Starting worker', preparing_media: 'Preparing media',
  waiting_for_ai: 'Waiting for Luna', receiving_ai: 'Receiving Luna’s response', generating_layers: 'Generating layers',
  completed: 'Generation complete', failed: 'Generation needs attention', superseded: 'Superseded', timed_out: 'Generation timed out',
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
  const eta = run.eta?.source === 'luna' ? run.eta : null
  const estimateClock = eta ? Math.max(now, Date.parse(eta.receivedAt)) : now
  const remaining = reconnecting || !eta || run.finishedAt ? null : Date.parse(eta.upperAt) - estimateClock
  const slow = remaining !== null && remaining <= 0
  const lower = eta ? Math.max(0, Math.floor((Date.parse(eta.lowerAt) - estimateClock) / 5000) * 5) : 0
  const upper = remaining !== null && remaining > 0 ? Math.ceil(remaining / 5000) * 5 : 0
  const since = Math.max(0, Math.floor((end - Date.parse(run.lastProgressAt ?? run.stageAt)) / 1000))
  const label = generationLabels[run.stage]
  const repair = !run.finishedAt && run.shotRepair?.attempt ? run.shotRepair : null
  const stage = repair ? `Repairing remaining shots · ${repair.attempt} of ${repair.limit}`
    : run.stage === 'generating_layers' && run.mode === 'change' ? 'Generating changes'
      : run.personal ? label.replace('Luna',run.personal.model) : label
  return {
    elapsed,
    since: !run.finishedAt && since >= 10 ? 'Last update ' + since + ' s ago' : null,
    estimate: upper ? (run.personal?.model ?? 'Luna') + ' estimates ' + (lower && lower < upper ? lower + '–' : '') + upper + ' s left' : null,
    lastStage: reconnecting && !run.finishedAt ? stage : null,
    title: reconnecting && !run.finishedAt ? 'Reconnecting' : slow && !repair ? 'Still generating' : stage,
    hasEstimate: Boolean(eta && !run.finishedAt),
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
  onRetry: (id: string, fundingId?: string) => void
}) {
  const [detail, setDetail] = useState<{ runId: string; id: string } | null>(null)
  const now = useRunClock(observedAt, Boolean(run && !run.finishedAt))
  if (!run) return reconnecting ? <p className={styles.generationReconnect} role="status">Reconnecting</p> : null
  const time = runTime(run, now, reconnecting)
  const shots = run.shotRepair?.shots
  const slots = shots?.length ? shots : run.slots
  const location = detail?.runId === run.runId ? slots?.find(slot => slot.id === detail.id) : undefined
  const failed = slots?.filter(slot => slot.state === 'failed').length ?? 0
  const skipped = slots?.filter(slot => slot.state === 'skipped').length ?? 0
  const ready = shots?.length ? shots.filter(shot => shot.state === 'ready').length : run.readyCount
  const count = slots && ready + ' of ' + slots.length + (shots?.length ? ' shots ready' : ' layers ready')
  const summary = [count, skipped ? skipped + ' skipped' : null, failed ? failed + ' failed' : null].filter(Boolean).join(' · ')
  return <section className={styles.generationStrip} data-stage={time.slow ? 'slow' : run.stage} aria-label="Generation progress">
    <div className={styles.generationLabel}>
      <strong>{time.title}</strong>
      {run.failure && <span>{run.failure.message || 'The worker could not determine the cause.'}</span>}
      {run.stage === 'queued' && availability}
      {run.retryable && <button className={styles.button} type="button" onClick={() => onRetry(run.runId)}>
        Retry with Luna
      </button>}
      {run.retryable && !/^(CONTENT_BLOCKED|STORAGE|UPLOAD|RENDER)/.test(run.failure?.code ?? '') && <PersonalVideoButton styleReview={run.styleReview} label="Retry with my key" onConfirm={id => onRetry(run.runId,id)} />}
    </div>
    {slots && <div className={styles.generationSummary}>
      <div className={styles.generationMarks} role="group" aria-label={shots?.length ? 'Shots in this generation' : 'Layers in this generation'}>
        {slots.map((slot, index) => {
          const label = (layerNames[slot.id] ?? ('name' in slot ? slot.name : 'Layer ' + (index + 1))) + ', ' + slotLabels[slot.state]
          return <button key={slot.id} type="button" className={styles.generationMark} data-state={slot.state}
            aria-pressed={selectedId === slot.id || location?.id === slot.id} aria-label={label} title={label}
            onClick={() => { setDetail(slot.state === 'skipped' ? { runId: run.runId, id: slot.id } : null); onSelectSlot(slot.id) }} />
        })}
      </div>
      <span>{count}{(skipped > 0 || failed > 0) && <small>{skipped > 0 ? ' · ' + skipped + ' skipped' : ''}{failed > 0 ? ' · ' + failed + ' failed' : ''}</small>}</span>
      {location && 'reason' in location && location.reason && <p className={styles.generationDetail}>{skipNotes[location.reason]}</p>}
    </div>}
    <div className={styles.generationTime}><strong>{time.elapsed}</strong>{time.estimate && <span>{time.estimate}</span>}
      {time.lastStage && <span>{time.lastStage}</span>}
      {time.since && <span>{time.since}</span>}</div>
    <p role="status" className={styles.generationAnnouncement}>{[time.title, summary].filter(Boolean).join('. ')}</p>
    <span role="status" className={styles.generationAnnouncement}>{time.hasEstimate ? (run.personal?.model ?? 'Luna') + '’s estimate is available.' : ''}</span>
  </section>
}

export function LayerRunStatus({ run, reconnecting, observedAt, ready, onRetry }: {
  run: LayerGenerationRun; reconnecting: boolean; observedAt?: string; ready: boolean; onRetry: (id: string) => void
}) {
  const now = useRunClock(observedAt, !run.finishedAt)
  const time = runTime(run, now, reconnecting)
  return <div className={styles.layerRunStatus}>
    <span role="status">{time.title}{ready && !run.finishedAt ? ' · You can keep editing' : ''}</span>
    <small>{[time.lastStage, time.estimate, time.elapsed, time.since].filter(Boolean).join(' · ')}</small>
    <span role="status" className={styles.generationAnnouncement}>{time.hasEstimate ? 'Luna’s estimate is available.' : ''}</span>
    {run.retryable && <button type="button" className={styles.inlineAction} onClick={() => onRetry(run.runId)}>Retry</button>}
  </div>
}

export function LayerRowProgress({ run, observedAt, reconnecting }: {
  run: LayerGenerationRun; observedAt?: string; reconnecting: boolean
}) {
  const now = useRunClock(observedAt, !run.finishedAt)
  const time = runTime(run, now, reconnecting)
  if (run.finishedAt) return time.title
  return <>{time.estimate ?? [time.title, time.lastStage, time.elapsed].filter(Boolean).join(' · ')}</>
}
