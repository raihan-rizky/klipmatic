import type { Sql } from 'postgres'
import type { Settings, Tier } from './policy'
import { UUID } from '../hyperframes/errors'

export type Allowance = {
  unlimited: boolean
  notice?: { completed: number; cap: number; threshold: number; period: string }
  guest: boolean
  tier: Tier
  left: number
  pending: number
  reset: string
  extra: number
  full: boolean
  reserved: boolean
  started: boolean
  starting: boolean
  editsLeft: number | null
  tokensLeft: number
}

export async function allowance(sql: Sql, owner: string | null, revision?: string, operator = false): Promise<Allowance> {
  const [row] = await sql`with current_period as materialized (select generation_period() as start),
    identity as (select coalesce((select coalesce((to_jsonb(u)->>'is_anonymous')::boolean, false) from auth.users u
      where u.id=${owner}),true) as guest),
    video as (select coalesce(r.video_origin,r.id) as origin from hyperframe_revisions r
      join projects p on p.id=r.project_id where r.id=${revision && UUID.test(revision) ? revision : null} and p.user_id=${owner}),
    monthly as (select count(*)::int as total, count(*) filter(where status='done')::int as done,
      count(*) filter(where owner_id=${owner})::int as personal,
      count(*) filter(where owner_id=${owner} and status='held')::int as pending
      from generation_usage where period=(select start from current_period) and is_video and not exempt and not personal and status<>'failed'),
    work as (select bool_or(is_video and status='done') as started, bool_or(is_video and status='held') as starting,
      count(*) filter(where not is_video and status<>'failed')::int as edits
      from generation_usage join video using(origin)),
    charges as (select coalesce(sum(tokens),0)::float8 as spent from generation_calls
      join generation_usage using(run_id) join video using(origin) where not is_video)
    select settings, guest, monthly.*,work.*,spent,
      (select ends from generation_periods where starts=(select start from current_period)) as ends
      from generation_policy,identity,monthly,work,charges`
  const cfg = row!.settings as Settings
  const tier = row!.guest ? cfg.guest : cfg.registered
  const unlimited = operator && !!owner && !row!.guest
  const [notice] = unlimited ? await sql`select completed,cap,threshold,period from generation_alerts
    where acknowledged_at is null order by created_at desc limit 1` : []
  const left = Math.max(0, tier.videos - row!.personal)
  const available = Math.max(0, cfg.cap - row!.total)
  return {
    ...(notice && { notice: { completed: notice.completed, cap: notice.cap, threshold: notice.threshold,
      period: new Date(notice.period).toISOString() } }),
    unlimited, guest: row!.guest, tier: unlimited ? {
      ...tier, personalKeys: true, access: true, generate: true, edit: true, manual: true, preview: true, export: true, history: true,
      download: true, edits: null, durations: [10, 15, 30], images: 5, imageMiB: 10, prompt: 4000, layerPrompt: 4000,
    } : { ...tier, generate: tier.generate && cfg.generate, edit: tier.edit && cfg.edit },
    left, pending: row!.pending, reset: new Date(row!.ends ?? (await sql`select ends from generation_periods order by starts desc limit 1`)[0]!.ends).toISOString(),
    full: !unlimited && row!.done >= cfg.cap, reserved: !unlimited && available === 0 && row!.done < cfg.cap,
    extra: row!.guest && cfg.registered.access && cfg.registered.generate && cfg.generate
      ? Math.max(0, Math.min(available, cfg.registered.videos - row!.personal) - Math.min(available, left)) : 0,
    started: !!row!.started, starting: !!row!.starting,
    editsLeft: unlimited || tier.edits === null ? null : Math.max(0, tier.edits - row!.edits),
    tokensLeft: Math.max(0, tier.tokens - row!.spent),
  }
}
