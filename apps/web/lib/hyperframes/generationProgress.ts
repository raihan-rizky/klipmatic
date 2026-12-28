import { createHash } from 'node:crypto'

export type GenerationStage = 'queued' | 'starting' | 'preparing_media' | 'waiting_for_ai' |
  'receiving_ai' | 'generating_layers' | 'completed' | 'failed' | 'superseded' | 'timed_out'
export type LayerGenerationMode = 'scene' | 'new' | 'change'

export interface LayerGenerationSlot {
  id: string
  state: 'pending' | 'ready' | 'failed' | 'skipped'
  dependencyId?: string
  reason?: 'manual_takeover' | 'group_removed' | 'layer_removed' | 'superseded'
  settledAt?: string
}

export interface ShotGenerationProgress {
  attempt: number
  limit: number
  shots: Array<Pick<LayerGenerationSlot, 'id' | 'state'> & { name: string; start: number; end: number }>
}

export interface LayerGenerationRun {
  shotRepair?: ShotGenerationProgress
  styleReference?: boolean
  failure?: {code:string | null;message:string | null}
  personal?: {provider:string;model:string}
  runId: string
  attempt: number
  mode: LayerGenerationMode
  stage: GenerationStage
  queuedAt: string
  stageAt: string
  lastProgressAt?: string
  finishedAt: string | null
  slots: LayerGenerationSlot[] | null
  readyCount: number
  retryable: boolean
  eta: { source: 'luna'; receivedAt: string; lowerAt: string; upperAt: string } | null
}

export interface LayerGenerationReport {
  observedAt: string
  cursor: string
  scene: LayerGenerationRun | null
  byLayer: Record<string, LayerGenerationRun>
}

interface AttemptRow {
  attempt: number
  queued_at: string
  claimed_at: string | null
  media_started_at: string | null
  dispatched_at: string | null
  first_content_at: string | null
  first_ready_at: string | null
  first_text_at?: string | null
  finished_at: string | null
  updated_at: string
  outcome: 'completed' | 'failed' | 'superseded' | null
  slots: LayerGenerationSlot[] | null
  ready_count: number
  luna_estimate_at: string | null
  luna_lower_at: string | null
  luna_upper_at: string | null
}

export interface GenerationRunRow {
  shot_repair?: {
    attempt: number
    limit: number
    outline: Array<{ id: string; name: string; start: number; end: number }>
    approved: string[]
    visible: string[]
  }
  style_reference?: boolean
  failure?: {code:string | null;message:string | null}
  personal?: {provider:string;model:string}
  run_id: string
  target_id: string
  mode: LayerGenerationMode
  status: 'queued' | 'running' | 'done' | 'failed'
  created_at: string
  job_at: string | null
  job_attempt: number | null
  job_running: boolean | null
  timed_out_at: string | null
  attempt_data: AttemptRow | null
}

const iso = (time: string | Date) => new Date(time).toISOString()

export function hasGenerationWork(hasPlan: boolean, hasUnfinishedSlots: boolean) {
  return !hasPlan || hasUnfinishedSlots
}

function runProgress(row: GenerationRunRow, unfinishedRuns: ReadonlySet<string>): LayerGenerationRun {
  const attempt = row.attempt_data
  const outcome = attempt?.outcome ?? (row.status === 'done' ? 'completed' : row.status === 'failed' ? 'failed' : null)
  const slots = attempt?.slots ?? null
  const finished = outcome ? attempt?.finished_at ?? row.job_at ?? row.created_at : row.timed_out_at
  let stage: GenerationStage = 'queued'
  if (outcome) stage = outcome
  else if (row.timed_out_at) stage = 'timed_out'
  else if (attempt?.first_content_at || attempt?.first_ready_at) stage = 'generating_layers'
  else if (attempt?.first_text_at) stage = 'receiving_ai'
  else if (attempt?.dispatched_at) stage = 'waiting_for_ai'
  else if (attempt?.media_started_at) stage = 'preparing_media'
  else if (attempt?.claimed_at || row.status === 'running') stage = 'starting'
  const queuedAt = iso(attempt?.queued_at ?? row.created_at)
  const stageAt = iso(finished ?? attempt?.first_content_at ?? attempt?.first_ready_at ?? attempt?.first_text_at ?? attempt?.dispatched_at ??
    attempt?.media_started_at ?? attempt?.claimed_at ?? queuedAt)
  const repair = row.shot_repair
  const lastProgressAt = (slots ?? []).reduce((latest, slot) => slot.settledAt && iso(slot.settledAt) > latest
    ? iso(slot.settledAt) : latest, repair && attempt ? iso(attempt.updated_at) : stageAt)
  const shotRepair: ShotGenerationProgress | undefined = repair ? {
    attempt: repair.attempt, limit: repair.limit,
    shots: repair.outline.map(shot => {
      const id = 'scene-' + shot.id
      const state = repair.approved.includes(shot.id) ? (repair.visible.includes(id) ? 'ready' : 'skipped')
        : finished ? 'failed' : 'pending'
      return { ...shot, id, state }
    }),
  } : undefined
  return {
    ...(row.failure && {failure:row.failure}),
    ...(row.style_reference && {styleReference: true}),
    ...(row.personal && {personal:row.personal}),
    ...(shotRepair && {shotRepair}),
    runId: row.run_id, attempt: attempt?.attempt ?? Math.max(1, row.job_attempt ?? 0), mode: row.mode,
    stage, queuedAt, stageAt, lastProgressAt, finishedAt: finished ? iso(finished) : null,
    slots, readyCount: attempt?.ready_count ?? 0,
    retryable: (stage === 'failed' || stage === 'timed_out') &&
      hasGenerationWork(slots !== null, unfinishedRuns.has(row.run_id)),
    eta: !finished && row.job_running && attempt?.attempt === row.job_attempt &&
      attempt.luna_estimate_at && attempt.luna_lower_at && attempt.luna_upper_at
      ? { source: 'luna', receivedAt: iso(attempt.luna_estimate_at), lowerAt: iso(attempt.luna_lower_at), upperAt: iso(attempt.luna_upper_at) } : null,
  }
}

export function layerGenerationReport(rows: GenerationRunRow[], observedAt: Date, unfinishedRuns: ReadonlySet<string>): LayerGenerationReport | undefined {
  if (!rows.length) return undefined
  const scene = rows.find(row => row.mode === 'scene')
  return {
    observedAt: iso(observedAt),
    cursor: createHash('sha256').update(JSON.stringify(rows.map(row => [
      row.run_id, row.status, row.job_attempt, row.job_running, row.attempt_data?.attempt, row.attempt_data?.updated_at,
      row.attempt_data?.luna_lower_at, row.attempt_data?.luna_upper_at, row.timed_out_at,
    ]))).digest('base64url'),
    scene: scene ? runProgress(scene, unfinishedRuns) : null,
    byLayer: Object.fromEntries(rows.filter(row => row.mode !== 'scene').map(row => [row.target_id, runProgress(row, unfinishedRuns)])),
  }
}
