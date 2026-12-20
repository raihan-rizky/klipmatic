import type { Sql } from 'postgres'
import { UUID, HyperframeError } from '../hyperframes/errors'
import { policyError, type Settings, type OperatorState } from './policy'

type Identity = { id: string; email?: string; email_confirmed_at?: string; is_anonymous?: boolean }
let warned = false

export function isOperator(user: Identity | null, env: Record<string, string | undefined> = process.env) {
  const email = env.KLIPMATIC_OPERATOR_EMAIL?.trim().toLowerCase()
  const id = env.KLIPMATIC_OPERATOR_USER_ID?.trim()
  if (!email || !/^[^@+,;\s]+@[^@,;\s]+$/.test(email) || !id || !UUID.test(id)) {
    if (!warned && env === process.env) {
      console.warn('operator.binding.missing')
      warned = true
    }
    return false
  }
  return !!user && user.is_anonymous === false && !!user.email_confirmed_at &&
    user.id === id && user.email?.trim().toLowerCase() === email
}

export async function readOperator(sql: Sql): Promise<OperatorState> {
  return sql.begin('isolation level repeatable read', async tx => {
    // Preserve PostgreSQL's microseconds when looking up the exact period key.
    const [meta] = await tx`select version, settings, updated_at, generation_period()::text as period from generation_policy`
    const period = meta!.period
    const [usage] = await tx`select
        count(*) filter(where is_video and exempt and status='done')::int as "operatorVideos",
        count(*) filter(where is_video and personal and status='done')::int as "personalVideos",
        count(*) filter(where is_video and not exempt and not personal and status='done')::int as completed,
        count(*) filter(where is_video and not exempt and not personal and status='held')::int as held
      from generation_usage where period=${period}::text::timestamptz`
    const [activity] = await tx`select count(*) filter(where personal)::int as "personalCalls",
        coalesce(sum(tokens) filter(where personal),0)::float8 as "personalTokens",
        count(*) filter(where personal and estimated)::int as "personalEstimated", count(*) filter(where personal and refused)::int as "personalRefused",
        count(*)::int as calls, count(*) filter(where not is_video)::int as edits,
        coalesce(sum(tokens),0)::float8 as tokens, count(*) filter(where estimated)::int as estimated,
        count(*) filter(where refused)::int as refused
      from generation_calls join generation_usage using(run_id) where period=${period}::text::timestamptz`
    const [stats] = await tx`select ends, proxy_bytes::float8 as "proxyBytes",
      (select count(*)::int from worker_capacity where ready and 'hyperframes_layers'=any(supported_types)
        and reported_at > now()-interval '30 seconds') as workers,
      (select coalesce(sum(bytes),0)::float8 from media_assets where source='upload' and status in ('uploading','ready')) +
      (select coalesce(sum(bytes),0)::float8 from hyperframe_exports where status in ('uploading','ready')) as storage
      from generation_periods where starts=${period}::text::timestamptz`
    const alerts = await tx`select id,period,threshold,completed,cap from generation_alerts
      where acknowledged_at is null order by created_at desc`
    const history = await tx`select version,changed_at as changed,before_settings as before,after_settings as after
      from generation_history order by version desc limit 30`
    return { version: meta!.version, settings: meta!.settings, updated: meta!.updated_at,
      ...stats, ...usage, ...activity, alerts, history, enabled: process.env.HYPERFRAMES_ENABLED === 'true' }
  }) as unknown as Promise<OperatorState>
}

export async function savePolicy(sql: Sql, actor: string, version: number, raw: unknown) {
  const message = policyError(raw)
  if (message || !Number.isSafeInteger(version)) throw new HyperframeError('INVALID_POLICY', message ?? 'Versi tidak valid.')
  const settings = raw as Settings
  const alert = await sql.begin(async tx => {
    const [old] = await tx`select version, settings from generation_policy for update`
    if (version !== old!.version) throw new HyperframeError('STALE', 'Pengaturan berubah di tab lain.', 409)
    const [zone] = await tx`select 1 from pg_timezone_names where name=${settings.zone}`
    if (!zone) throw new HyperframeError('INVALID_POLICY', 'Zona waktu tidak dikenal server.')
    const [current] = await tx`select generation_period()::text as period`
    const next = tx.json(settings)
    await tx`update generation_policy set version=version+1, settings=${next}, updated_at=clock_timestamp()`
    await tx`insert into generation_history(version,actor,before_settings,after_settings)
      values(${version+1},${actor},${tx.json(old!.settings)},${next})`
    await tx`insert into worker_job_limits(job_type,max_active) values('hyperframes_layers',${settings.concurrency})
      on conflict(job_type) do update set max_active=excluded.max_active`
    const [notice] = await tx`select generation_alert(${current!.period}::text::timestamptz) as id`
    return notice!.id
  })
  if (alert) console.warn(JSON.stringify({ event: 'generation.threshold', id: alert }))
}

export async function acknowledge(sql: Sql, id: string) {
  if (!UUID.test(id)) throw new HyperframeError('INVALID_ALERT', 'Periksa nomor peringatan.')
  await sql`update generation_alerts set acknowledged_at=now() where id=${id} and acknowledged_at is null`
}
