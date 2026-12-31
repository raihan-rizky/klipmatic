import type { Sql } from 'postgres'
import { savedCandidateDrafts } from './candidates'
import { editorClipHref, editorHref } from './hyperframes/editorLocation'
import { UUID } from './hyperframes/errors'
import { MAX_QUEUE_WAIT_MS, PIPELINE_TYPES } from './projectJobs'
import { HISTORY_PAGE_SIZE, HISTORY_RETENTION_MS, VIDEO_PLATFORMS, type AnalysisProgress, type HistoryEntry, type HistoryPage, type HistoryView } from './history'

const ENTRY_KINDS = ['analysis', 'clip', 'editor', 'video', 'legacy_video'] as const
type EntryKind = (typeof ENTRY_KINDS)[number]
type Cursor = [timestamp: string, kind: EntryKind, id: string]

interface EntryRow {
  id: string
  project_id: string
  kind: EntryKind
  cursor_time: string
  title: string | null
  context: string | null
  platform: string | null
  candidate_id: string | null
  revision_id: string | null
  revision: number | null
  editor_status: 'draft' | 'working' | 'ready' | 'failed' | null
  probe: { width?: number; height?: number } | null
}

function readCursor(value?: string): Cursor | null {
  if (!value || value.length > 180 || !/^[a-zA-Z0-9_-]+$/.test(value)) return null
  try {
    const row: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))
    if (!Array.isArray(row) || row.length !== 3) return null
    const [time, kind, id] = row
    if (typeof time !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(time)
      || !ENTRY_KINDS.includes(kind) || typeof id !== 'string' || !UUID.test(id)) return null
    if (new Date(time).toISOString().slice(0, 19) !== time.slice(0, 19)) return null
    return [time, kind, id]
  } catch {
    return null
  }
}

function historyCutoff(sql: Sql) {
  return sql`statement_timestamp() - ${HISTORY_RETENTION_MS} * interval '1 millisecond'`
}

export async function readAnalysisProgress(sql: Sql, userId: string, projectIds: string[]): Promise<AnalysisProgress[]> {
  if (!projectIds.length) return []
  const rows = await sql<Array<{
    project_id: string; stage: AnalysisProgress['stage']; status: AnalysisProgress['status'];
    progress: number | null; timeout: AnalysisProgress['timeout']; retry_at: Date | null;
    candidate_count: number; ready_count: number; failed_count: number; active_count: number;
  }>>`
    select p.id as project_id, j.type as stage, j.status, j.progress,
      case when j.status = 'queued' and j.ready_at + ${MAX_QUEUE_WAIT_MS} * interval '1 millisecond' <= statement_timestamp() then 'queue_wait'
           when j.status = 'running' and j.worker_deadline_at <= statement_timestamp() then 'execution'
      end as timeout,
      case when j.status = 'queued' and j.attempts > 0 and j.run_after > statement_timestamp()
           then j.run_after end as retry_at,
      candidates.candidate_count, candidates.ready_count, candidates.failed_count, candidates.active_count
    from projects p
    join sources s on s.id = p.source_id
    left join lateral (
      select j.type, j.status, j.progress, j.attempts, j.run_after, j.worker_deadline_at, worker_ready_at(j) as ready_at
      from jobs j
      where j.project_id = p.id and j.user_id = p.user_id and j.type = any(${sql.array([...PIPELINE_TYPES])}::text[])
      order by j.created_at desc, j.id desc limit 1
    ) j on true
    cross join lateral (
      select count(*)::int as candidate_count,
        count(*) filter (where ranked.preview_status = 'ready' and ranked.preview_r2_key is not null)::int as ready_count,
        count(*) filter (where ranked.preview_status = 'failed')::int as failed_count,
        count(*) filter (where ranked.preview_active)::int as active_count
      from (
        select case
            when c.preview_status = 'ready' then 'ready'
            when preview.status in ('queued','running') then 'pending'
            when preview.status in ('failed','dead') then 'failed'
            else c.preview_status
          end as preview_status, c.preview_r2_key,
          preview.status in ('queued','running') and c.preview_status <> 'ready' as preview_active
        from clip_candidates c
        left join lateral (
          select j.status from jobs j
          where j.project_id = p.id and j.user_id = p.user_id and j.type = 'render_candidate_preview'
            and j.payload->>'candidate_id' = c.id::text
          order by (j.status in ('queued','running')) desc, j.created_at desc, j.id desc limit 1
        ) preview on true
        where c.project_id = p.id
        order by c.score desc, c.start_sec, c.id limit 10
      ) ranked
    ) candidates
    where p.id = any(${sql.array(projectIds)}::uuid[]) and p.kind = 'clipper' and p.user_id = ${userId}
      and (s.is_public or s.owner_user_id = p.user_id)
      and p.created_at > ${historyCutoff(sql)}
  `
  return rows.map(row => ({
    projectId: row.project_id,
    stage: row.stage,
    status: row.status,
    progress: row.progress,
    timeout: row.timeout,
    retryAt: row.retry_at?.toISOString() ?? null,
    candidateCount: row.candidate_count,
    readyPreviewCount: row.ready_count,
    failedPreviewCount: row.failed_count,
    activePreviewCount: row.active_count,
  }))
}

export async function listHistory(sql: Sql, userId: string, view: HistoryView, after?: string): Promise<HistoryPage> {
  const cursor = readCursor(after)
  const analyses = view === 'semua' || view === 'analisis'
  const edits = view === 'semua' || view === 'editor'
  const videos = view === 'semua' || view === 'video'
  const rows = await sql<EntryRow[]>`
    with owned as (
      select p.id, p.kind, p.title, p.created_at,
        case when s.kind = 'other' then split_part(s.external_id, ':', 1) else s.kind end as platform,
        s.title as source_title
      from projects p
      left join sources s on s.id = p.source_id
      where p.user_id = ${userId} and
        (p.kind = 'hyperframes' or (p.kind = 'clipper' and (s.is_public or s.owner_user_id = p.user_id)))
    ), entries as (
      select p.id, p.id as project_id, 'analysis'::text as kind, p.created_at as activity_at,
        p.source_title as title, null::text as context, p.platform,
        null::uuid as candidate_id, null::uuid as revision_id, null::int as revision,
        null::text as editor_status, null::jsonb as probe
      from owned p where ${analyses} and p.kind = 'clipper'
      union all
      select draft.id, p.id, 'clip', draft.saved_at, c.title, p.source_title,
        p.platform, c.id, null, null, null, null
      from owned p
      join (${savedCandidateDrafts(sql, userId)}) draft on draft.project_id = p.id
      join clip_candidates c on c.id = draft.candidate_id and c.project_id = p.id
      where ${edits}
        and not exists (select 1 from hyperframe_revisions imported where imported.imported_clip_id = draft.id)
      union all
      select cl.id, p.id, 'clip', cl.updated_at, 'Timeline HyperFrames', nullif(p.title, 'Untitled motion'),
        null, null, null, null, null, null
      from owned p
      join clips cl on cl.project_id = p.id
      where ${edits} and p.kind = 'hyperframes' and (cl.origin_revision_id is not null or cl.origin_export_id is not null)
        and cl.updated_at > cl.created_at
      union all
      select p.id, p.id, 'editor', greatest(h.updated_at, saved.updated_at, imported_revision_activity.updated_at, imported_activity.updated_at),
        coalesce(nullif(p.title, 'Untitled motion'), left(h.draft->>'prompt', 150)), null, null, null,
        r.id, r.number,
        case when state.value = 'failed' then 'failed'
             when state.value = 'ready' then 'ready'
             when r.id is not null then 'working' else 'draft' end,
        null
      from owned p
      join hyperframe_projects h on h.project_id = p.id
      left join lateral (
        select scene.revision_id, scene.updated_at from hyperframe_layer_scenes scene
        join hyperframe_revisions revision on revision.id = scene.revision_id
        where scene.project_id = p.id and scene.edit_version > 0
          and not (revision.input ? 'clipLayerFor')
        order by scene.updated_at desc, scene.revision_id desc limit 1
      ) saved on true
      left join lateral (
        select r.id, r.number, r.source_status
        from hyperframe_revisions r where r.project_id = p.id and not (r.input ? 'clipLayerFor')
        order by (r.id = coalesce(h.active_revision_id,
          case when saved.updated_at > h.updated_at then saved.revision_id end,
          h.selected_revision_id)) desc nulls last, r.number desc
        limit 1
      ) r on true
      left join lateral (
        select max(revision.updated_at) as updated_at
        from hyperframe_revisions revision
        where revision.project_id = p.id and revision.imported_clip_id is not null
      ) imported_revision_activity on true
      left join lateral (
        select max(cl.updated_at) as updated_at
        from hyperframe_revisions imported
        join clips cl on cl.id = imported.imported_clip_id
        where imported.project_id = p.id
      ) imported_activity on true
      left join hyperframe_layer_scenes scene on scene.revision_id = r.id and scene.project_id = p.id
      cross join lateral (select coalesce(scene.state, r.source_status) as value) state
      where ${edits} and p.kind = 'hyperframes' and h.draft->>'clipLayerWorkspace' is distinct from 'true'
      union all
      select e.id, p.id, 'video', e.completed_at, e.label, nullif(p.title, 'Untitled motion'),
        null, null, e.revision_id, null, null, e.probe
      from owned p join hyperframe_exports e on e.project_id = p.id
      where ${videos} and e.user_id = ${userId} and e.status = 'ready' and e.video_key is not null
      union all
      select r.id, p.id, 'legacy_video', r.updated_at, 'Versi ' || r.number,
        nullif(p.title, 'Untitled motion'), null, null, r.id, null, null, r.probe
      from owned p join hyperframe_revisions r on r.project_id = p.id
      where ${videos} and r.render_status = 'ready' and r.video_key is not null
    )
    select entries.*, to_char(activity_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_time
    from entries
    where activity_at > ${historyCutoff(sql)}
      ${cursor ? sql`and (activity_at, kind, id) < (${cursor[0]}::text::timestamptz, ${cursor[1]}, ${cursor[2]}::uuid)` : sql``}
    order by activity_at desc, kind desc, id desc
    limit ${HISTORY_PAGE_SIZE + 1}
  `

  const page = rows.slice(0, HISTORY_PAGE_SIZE)
  const summaries = await readAnalysisProgress(sql, userId, page.filter(row => row.kind === 'analysis').map(row => row.id))
  const byProject = new Map(summaries.map(summary => [summary.projectId, summary]))
  const items: HistoryEntry[] = []
  for (const row of page) {
    const common = { id: row.id, projectId: row.project_id, activityAt: new Date(row.cursor_time).toISOString() }
    const platform = VIDEO_PLATFORMS[row.platform ?? ''] ?? 'Video'
    switch (row.kind) {
      case 'analysis': {
        const progress = byProject.get(row.id)
        if (progress) items.push({
          ...common, kind: 'analysis', title: row.title?.trim() || (row.platform && VIDEO_PLATFORMS[row.platform] ? 'Video ' + platform : 'Video sumber'), platform,
          href: '/projects/' + row.id, progress,
        })
        break
      }
      case 'clip':
        items.push({
          ...common, kind: 'clip', title: row.title || 'Draf klip', candidateId: row.candidate_id,
          projectTitle: row.context || (row.candidate_id ? platform : 'HyperFrames'),
          href: row.candidate_id ? editorClipHref(row.id) : '/clips/' + row.id,
        })
        break
      case 'editor':
        items.push({
          ...common, kind: 'editor', title: row.title?.split(/\r?\n/)[0]?.trim() || 'Proyek HyperFrames',
          revision: row.revision, status: row.editor_status ?? 'draft', href: editorHref(row.project_id, row.revision_id ?? undefined),
        })
        break
      case 'video':
      case 'legacy_video': {
        const legacy = row.kind === 'legacy_video'
        const media = '/api/hyperframes/projects/' + row.project_id + (legacy ? '/revisions/' : '/exports/') + row.id
        const width = row.probe?.width
        const height = row.probe?.height
        const dimensions = width && height && width > 0 && height > 0 ? { width, height } : { width: 1080, height: 1920 }
        items.push({
          ...common, kind: 'video', legacy, title: row.title || 'Video HyperFrames',
          projectTitle: row.context || 'HyperFrames', href: editorHref(row.project_id, row.revision_id ?? undefined),
          videoUrl: media + '/video', downloadUrl: media + '/download', ...dimensions,
        })
        break
      }
    }
  }
  const last = page.at(-1)
  const nextCursor = last && rows.length > HISTORY_PAGE_SIZE
    ? Buffer.from(JSON.stringify([last.cursor_time, last.kind, last.id])).toString('base64url')
    : null
  return { items, nextCursor }
}
