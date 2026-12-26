import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'

const id = () => uuid('id').primaryKey().default(sql`gen_random_uuid()`)
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
const updatedAt = () => timestamp('updated_at', { withTimezone: true })

export const profiles = pgTable('profiles', {
  userId: uuid('user_id').primaryKey(),
  displayName: text('display_name'),
  locale: text('locale').notNull().default('id'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
})

export const apiKeys = pgTable(
  'api_keys',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    label: text('label').notNull(),
    baseUrl: text('base_url'),
    model: text('model').notNull(),
    encryptedKey: text('encrypted_key').notNull(),
    keyIv: text('key_iv').notNull(),
    keyTag: text('key_tag').notNull(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'api_keys_provider_chk',
      sql`${t.provider} in ('gemini','openai_compat','anthropic_compat')`,
    ),
    index('api_keys_user_idx').on(t.userId),
  ],
)

export const sources = pgTable(
  'sources',
  {
    id: id(),
    kind: text('kind').notNull(),
    externalId: text('external_id').notNull(),
    isPublic: boolean('is_public').notNull(),
    ownerUserId: uuid('owner_user_id').references(() => profiles.userId, { onDelete: 'cascade' }),
    urlOriginal: text('url_original').notNull(),
    title: text('title'),
    channel: text('channel'),
    durationSec: integer('duration_sec'),
    thumbnailUrl: text('thumbnail_url'),
    audioR2Key: text('audio_r2_key'),
    audioSha256: text('audio_sha256'),
    provider: text('provider').notNull().default('yt-dlp'),
    isFixture: boolean('is_fixture').notNull().default(false),
    status: text('status').notNull().default('pending'),
    errorCode: text('error_code'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('sources_kind_chk', sql`${t.kind} in ('youtube','tiktok','gdrive','other')`),
    check('sources_status_chk', sql`${t.status} in ('pending','ready','failed')`),
    check(
      'sources_owner_chk',
      sql`(${t.isPublic} = true and ${t.ownerUserId} is null)
          or (${t.isPublic} = false and ${t.ownerUserId} is not null)`,
    ),
    uniqueIndex('sources_public_uniq').on(t.kind, t.externalId).where(sql`is_public`),
    uniqueIndex('sources_private_uniq')
      .on(t.kind, t.externalId, t.ownerUserId)
      .where(sql`not is_public`),
    index('sources_sha_idx').on(t.audioSha256),
  ],
)

export const transcripts = pgTable(
  'transcripts',
  {
    id: id(),
    sourceId: uuid('source_id')
      .notNull()
      .references(() => sources.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    language: text('language'),
    r2Key: text('r2_key').notNull(),
    wordCount: integer('word_count'),
    costUsd: numeric('cost_usd', { precision: 10, scale: 6 }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('transcripts_source_model_uniq').on(t.sourceId, t.model)],
)

export const llmRuns = pgTable(
  'llm_runs',
  {
    id: id(),
    sourceId: uuid('source_id')
      .notNull()
      .references(() => sources.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    promptVersion: text('prompt_version').notNull(),
    inputHash: text('input_hash').notNull(),
    output: jsonb('output').notNull(),
    costUsd: numeric('cost_usd', { precision: 10, scale: 6 }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('llm_runs_input_hash_uniq').on(t.inputHash)],
)

export const projects = pgTable(
  'projects',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    sourceId: uuid('source_id')
      .references(() => sources.id),
    kind: text('kind').notNull().default('clipper'),
    title: text('title').notNull(),
    settings: jsonb('settings').notNull().default({}),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('projects_user_idx').on(t.userId),
    check('projects_kind_chk', sql`${t.kind} in ('clipper','hyperframes')`),
    check('projects_source_chk', sql`(${t.kind} = 'hyperframes' and ${t.sourceId} is null) or (${t.kind} = 'clipper' and ${t.sourceId} is not null)`),
    unique('projects_id_kind_uniq').on(t.id, t.kind),
    unique('projects_id_user_uniq').on(t.id, t.userId),
  ],
)

export const clipCandidates = pgTable(
  'clip_candidates',
  {
    id: id(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    llmRunId: uuid('llm_run_id').references(() => llmRuns.id),
    startSec: numeric('start_sec', { precision: 10, scale: 3 }).notNull(),
    endSec: numeric('end_sec', { precision: 10, scale: 3 }).notNull(),
    score: numeric('score', { precision: 4, scale: 3 }).notNull(),
    baseScore: numeric('base_score', { precision: 4, scale: 3 }),
    analysisEvidence: jsonb('analysis_evidence').notNull().default({}),
    reframePath: jsonb('reframe_path'),
    title: text('title').notNull(),
    hookText: text('hook_text').notNull(),
    reason: text('reason'),
    transcriptSlice: text('transcript_slice').notNull(),
    thumbnailStatus: text('thumbnail_status').notNull().default('pending'),
    thumbnailR2Key: text('thumbnail_r2_key'),
    previewStatus: text('preview_status').notNull().default('pending'),
    previewR2Key: text('preview_r2_key'),
    createdAt: createdAt(),
  },
  (t) => [
    check('clip_candidates_range_chk', sql`${t.endSec} > ${t.startSec}`),
    check('clip_candidates_base_score_check', sql`${t.baseScore} between 0 and 1`),
    check('clip_candidates_analysis_evidence_check', sql`jsonb_typeof(${t.analysisEvidence}) = 'object'`),
    check('clip_candidates_reframe_path_check', sql`jsonb_typeof(${t.reframePath}) = 'object'`),
    check(
      'clip_candidates_thumbnail_status_chk',
      sql`${t.thumbnailStatus} in ('pending','ready','failed')`,
    ),
    check(
      'clip_candidates_preview_status_chk',
      sql`${t.previewStatus} in ('deferred','pending','rendering','ready','failed')`,
    ),
    index('clip_candidates_project_idx').on(t.projectId),
  ],
)

export const mediaSegments = pgTable(
  'media_segments',
  {
    id: id(),
    sourceId: uuid('source_id')
      .notNull()
      .references(() => sources.id, { onDelete: 'cascade' }),
    startSec: numeric('start_sec', { precision: 10, scale: 3 }).notNull(),
    endSec: numeric('end_sec', { precision: 10, scale: 3 }).notNull(),
    r2Key: text('r2_key').notNull(),
    bytes: bigint('bytes', { mode: 'number' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('media_segments_uniq').on(t.sourceId, t.startSec, t.endSec)],
)

export const clips = pgTable(
  'clips',
  {
    id: id(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    candidateId: uuid('candidate_id').references(() => clipCandidates.id),
    originRevisionId: uuid('origin_revision_id'),
    originExportId: uuid('origin_export_id'),
    editSpec: jsonb('edit_spec').notNull().default({}),
    editVersion: integer('edit_version').notNull().default(0),
    initializeReframe: boolean('initialize_reframe').notNull().default(false),
    renderStatus: text('render_status').notNull().default('draft'),
    outputR2Key: text('output_r2_key'),
    precisionTranscriptKey: text('precision_transcript_key'),
    durationSec: numeric('duration_sec', { precision: 10, scale: 3 }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'clips_render_status_chk',
      sql`${t.renderStatus} in ('draft','rendering','done','failed')`,
    ),
    check('clips_edit_version_check', sql`${t.editVersion} >= 0`),
    uniqueIndex('clips_origin_revision_uniq').on(t.originRevisionId).where(sql`origin_revision_id is not null`),
    uniqueIndex('clips_origin_export_uniq').on(t.originExportId).where(sql`origin_export_id is not null`),
    check('clips_hyperframe_origin_chk', sql`(${t.originRevisionId} is null or ${t.originExportId} is null)
      and (${t.candidateId} is null or (${t.originRevisionId} is null and ${t.originExportId} is null))`),
    check('clips_precision_transcript_key_chk', sql`${t.precisionTranscriptKey} is null or ${t.precisionTranscriptKey} ~ ('^clip-transcripts/' || ${t.id}::text || '/[a-f0-9]{64}[.]json$')`),
    foreignKey({ columns: [t.projectId, t.originRevisionId], foreignColumns: [hyperframeRevisions.projectId, hyperframeRevisions.id] }).onDelete('cascade'),
    foreignKey({ columns: [t.projectId, t.originExportId], foreignColumns: [hyperframeExports.projectId, hyperframeExports.id] }).onDelete('cascade'),
  ],
)

export const mediaAssets = pgTable(
  'media_assets',
  {
    id: id(),
    userId: uuid('user_id').references(() => profiles.userId, {
      onDelete: 'cascade',
    }),
    projectId: uuid('project_id').references(() => projects.id, {
      onDelete: 'set null',
    }),
    candidateClipId: uuid('candidate_clip_id').references(() => clips.id, {
      onDelete: 'cascade',
    }),
    source: text('source').notNull(),
    revisionId: uuid('revision_id'),
    exportId: uuid('export_id'),
    sha256: text('sha256'),
    mediaType: text('media_type').notNull(),
    status: text('status').notNull().default('uploading'),
    name: text('name').notNull(),
    storageKey: text('storage_key'),
    mimeType: text('mime_type').notNull(),
    bytes: bigint('bytes', { mode: 'number' }).notNull().default(0),
    width: integer('width'),
    height: integer('height'),
    durationSec: numeric('duration_sec', { precision: 10, scale: 3 }),
    hasAudio: boolean('has_audio').notNull().default(false),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('media_assets_source_chk', sql`${t.source} in ('candidate','upload','hyperframes')`),
    check('media_assets_sha256_chk', sql`${t.sha256} is null or ${t.sha256} ~ '^[a-f0-9]{64}$'`),
    check('media_assets_type_chk', sql`${t.mediaType} in ('image','audio','video')`),
    check(
      'media_assets_status_chk',
      sql`${t.status} in ('uploading','ready','failed','expired')`,
    ),
    check(
      'media_assets_owner_chk',
      sql`(${t.userId} is not null and ${t.projectId} is not null) or ${t.status} = 'expired'`,
    ),
    check(
      'media_assets_upload_chk',
      sql`${t.source} <> 'upload' or (${t.candidateClipId} is null and ${t.storageKey} is not null and ${t.expiresAt} is not null)`,
    ),
    check(
      'media_assets_candidate_chk',
      sql`${t.source} <> 'candidate' or ${t.candidateClipId} is not null`,
    ),
    uniqueIndex('media_assets_candidate_uniq').on(t.candidateClipId),
    uniqueIndex('media_assets_storage_key_uniq').on(t.storageKey),
    unique('media_assets_project_id_uniq').on(t.projectId, t.id),
    uniqueIndex('media_assets_revision_uniq').on(t.revisionId).where(sql`revision_id is not null`),
    uniqueIndex('media_assets_export_uniq').on(t.exportId).where(sql`export_id is not null`),
    foreignKey({ columns: [t.projectId, t.userId], foreignColumns: [projects.id, projects.userId] }).onDelete('cascade'),
    foreignKey({ columns: [t.projectId, t.revisionId], foreignColumns: [hyperframeRevisions.projectId, hyperframeRevisions.id] }).onDelete('cascade'),
    foreignKey({ columns: [t.projectId, t.exportId], foreignColumns: [hyperframeExports.projectId, hyperframeExports.id] }).onDelete('cascade'),
    check('media_assets_hyperframes_chk', sql`(${t.source} <> 'hyperframes' and ${t.revisionId} is null and ${t.exportId} is null)
      or (${t.source} = 'hyperframes' and (${t.revisionId} is null) <> (${t.exportId} is null) and ${t.projectId} is not null
      and ${t.userId} is not null and ${t.mediaType} = 'video' and ${t.storageKey} is not null and ${t.expiresAt} is null and ${t.candidateClipId} is null)`),
    index('media_assets_project_idx').on(t.projectId, t.status),
    index('media_assets_expiry_idx').on(t.status, t.expiresAt),
  ],
)

export const analysisProviderRuns = pgTable('analysis_provider_runs', {
  id: id(),
  sourceId: uuid('source_id').notNull().references(() => sources.id, { onDelete: 'cascade' }),
  scopeKey: text('scope_key').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  firstFailureAt: timestamp('first_failure_at', { withTimezone: true }),
  cutoffAt: timestamp('cutoff_at', { withTimezone: true }),
  calls: integer('calls').notNull().default(0),
  ineligibleRoutes: text('ineligible_routes').array().notNull().default(sql`'{}'::text[]`),
  leaseJobId: uuid('lease_job_id'),
  leaseAttempt: integer('lease_attempt'),
  leaseWorkerId: text('lease_worker_id'),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
}, t => [index('analysis_provider_runs_scope_idx').on(t.scopeKey, t.createdAt.desc())]).enableRLS()

export const analysisProviderCooldowns = pgTable('analysis_provider_cooldowns', {
  routeKey: text('route_key').primaryKey(),
  retryAt: timestamp('retry_at', { withTimezone: true }).notNull(),
}).enableRLS()

export const jobs = pgTable(
  'jobs',
  {
    id: id(),
    type: text('type').notNull(),
    payload: jsonb('payload').notNull(),
    status: text('status').notNull().default('queued'),
    priority: integer('priority').notNull().default(0),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    runAfter: timestamp('run_after', { withTimezone: true }).notNull().defaultNow(),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    lockedBy: text('locked_by'),
    workerDeadlineAt: timestamp('worker_deadline_at', { withTimezone: true }),
    workerCleanupUntil: timestamp('worker_cleanup_until', { withTimezone: true }),
    workerResourceKey: text('worker_resource_key'),
    workerQueueReadyAt: timestamp('worker_queue_ready_at', { withTimezone: true }),
    workerWaitMs: integer('worker_wait_ms').notNull().default(0),
    queueCheckpoint: smallint('queue_checkpoint').notNull().default(0),
    queueTimeoutLoggedFor: timestamp('queue_timeout_logged_for', { withTimezone: true }),
    progress: integer('progress').notNull().default(0),
    errorCode: text('error_code'),
    errorMsg: text('error_msg'),
    executionMeta: jsonb('execution_meta').notNull().default({}),
    continuationOf: uuid('continuation_of'),
    retryOf: uuid('retry_of'),
    analysisProviderRunId: uuid('analysis_provider_run_id').references(() => analysisProviderRuns.id, { onDelete: 'set null' }),
    userId: uuid('user_id').references(() => profiles.userId, { onDelete: 'cascade' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'jobs_type_chk',
      sql`${t.type} in ('ingest','transcribe','analyze','prepare_thumbnails','fetch_segments','probe_asset','render_previews',
        'render_candidate_preview','hyperframes_generate','hyperframes_render','hyperframes_validate','hyperframes_layers','hyperframes_export')`,
    ),
    check('jobs_candidate_preview_payload_chk',
      sql`${t.type} <> 'render_candidate_preview' or worker_job_uuid(${t.payload}->>'candidate_id') is not null`),
    uniqueIndex('jobs_candidate_preview_active_idx').on(sql`(${t.payload}->>'candidate_id')`)
      .where(sql`${t.type} = 'render_candidate_preview' and ${t.status} in ('queued','running')`),
    index('jobs_candidate_preview_latest_idx').on(t.projectId, sql`(${t.payload}->>'candidate_id')`, t.createdAt.desc(), t.id.desc())
      .where(sql`${t.type} = 'render_candidate_preview'`),
    check('jobs_status_chk', sql`${t.status} in ('queued','running','done','failed','dead')`),
    check('jobs_no_server_final_render', sql`${t.type} not in ('hyperframes_export','hyperframes_render','hyperframes_validate','hyperframes_generate') or ${t.status} not in ('queued','running')`),
    check('jobs_hyperframe_payload_chk', sql`${t.type} not in ('hyperframes_generate','hyperframes_render') or (${t.payload}->>'revision_id' is not null and ${t.payload}->>'stage_key' is not null)`),
    uniqueIndex('jobs_hyperframe_stage_uniq').on(t.type, sql`(${t.payload}->>'revision_id')`, sql`(${t.payload}->>'stage_key')`).where(sql`type in ('hyperframes_generate','hyperframes_render')`),
    check('jobs_layered_payload_chk', sql`(${t.type} <> 'hyperframes_validate' or (${t.payload}->>'revision_id' is not null and ${t.payload}->>'stage_key' is not null))
      and (${t.type} <> 'hyperframes_layers' or (${t.payload}->>'revision_id' is not null and ${t.payload}->>'run_id' is not null))
      and (${t.type} <> 'hyperframes_export' or (${t.payload}->>'export_id' is not null and ${t.payload}->>'attempt' is not null))`),
    uniqueIndex('jobs_hyperframe_validate_uniq').on(sql`(${t.payload}->>'revision_id')`, sql`(${t.payload}->>'stage_key')`).where(sql`type = 'hyperframes_validate'`),
    uniqueIndex('jobs_hyperframe_layers_uniq').on(sql`(${t.payload}->>'run_id')`).where(sql`type = 'hyperframes_layers'`),
    uniqueIndex('jobs_hyperframe_exports_uniq').on(sql`(${t.payload}->>'export_id')`, sql`(${t.payload}->>'attempt')`).where(sql`type = 'hyperframes_export'`),
    index('jobs_pick_idx').on(t.status, t.runAfter, t.priority),
    foreignKey({ columns: [t.continuationOf], foreignColumns: [t.id] }),
    foreignKey({ columns: [t.retryOf], foreignColumns: [t.id] }),
    uniqueIndex('jobs_continuation_uniq').on(t.continuationOf, t.type).where(sql`${t.continuationOf} is not null`),
    uniqueIndex('jobs_retry_uniq').on(t.retryOf).where(sql`${t.retryOf} is not null`),
    check('jobs_execution_meta_chk', sql`jsonb_typeof(${t.executionMeta}) = 'object'
      and ${t.executionMeta} - array['phase','reason','http_status','updated_at'] = '{}'
      and (not ${t.executionMeta} ? 'phase' or ${t.executionMeta}->>'phase' in ('preparing','resolving','captions','downloading','transcribing','analyzing','previews','retry_wait','failed','completed'))
      and (not ${t.executionMeta} ? 'reason' or ${t.executionMeta}->>'reason' ~ '^[A-Z][A-Z0-9_]{0,63}$')
      and (not ${t.executionMeta} ? 'http_status' or (jsonb_typeof(${t.executionMeta}->'http_status') = 'number' and (${t.executionMeta}->>'http_status')::int between 100 and 599))
      and (not ${t.executionMeta} ? 'updated_at' or ${t.executionMeta}->>'updated_at' ~ '^[0-9T:.+Z -]{10,40}$')`),
  ],
)

export const downloadSessionState = pgTable('download_session_state', {
  jobId: uuid('job_id').primaryKey().references(() => jobs.id, { onDelete: 'cascade' }),
  workerId: text('worker_id').notNull(),
  fingerprints: jsonb('fingerprints').notNull().default([]),
  captionRecoveryAttempt: integer('caption_recovery_attempt'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  index('download_session_worker_idx').on(t.workerId, t.updatedAt.desc()),
  check('download_session_caption_recovery_attempt_chk', sql`${t.captionRecoveryAttempt} > 1`),
  check('download_session_fingerprints_chk', sql`jsonb_typeof(${t.fingerprints}) = 'array'
    and jsonb_array_length(${t.fingerprints}) <= 6
    and not jsonb_path_exists(${t.fingerprints}, '$[*] ? (@.type() != "string" || !(@ like_regex "^[a-f0-9]{64}$"))')`),
]).enableRLS()

export const workerCapacity = pgTable('worker_capacity', {
  workerId: text('worker_id').primaryKey(),
  supportedTypes: text('supported_types').array().notNull(),
  resourceKey: text('resource_key'),
  ready: boolean('ready').notNull(),
  blockedTypes: text('blocked_types').array().notNull().default(sql`'{}'`),
  reportedAt: timestamp('reported_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
}).enableRLS()

export const workerJobLimits = pgTable('worker_job_limits', {
  jobType: text('job_type').primaryKey(),
  maxActive: integer('max_active').notNull(),
}, t => [check('worker_job_limits_max_active_check', sql`${t.maxActive} > 0`)]).enableRLS()

export const downloadWorkerState = pgTable('download_worker_state', {
  workerId: text('worker_id').primaryKey(),
  fingerprint: text('fingerprint').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [check('download_worker_state_fingerprint_check', sql`${t.fingerprint} ~ '^[a-f0-9]{64}$'`)]).enableRLS()

export const hyperframeProjects = pgTable('hyperframe_projects', {
  projectId: uuid('project_id').primaryKey(),
  kind: text('kind').notNull().default('hyperframes'),
  draft: jsonb('draft').notNull().default({ prompt: '', starterId: null, output: { width: 1080, height: 1920, fps: 30, duration: 15 }, assetIds: [], baseRevisionId: null }),
  draftVersion: integer('draft_version').notNull().default(0),
  activeRevisionId: uuid('active_revision_id'),
  selectedRevisionId: uuid('selected_revision_id'),
  createdAt: createdAt(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  foreignKey({ columns: [t.projectId, t.kind], foreignColumns: [projects.id, projects.kind] }).onDelete('cascade'),
  check('hyperframe_projects_kind_chk', sql`${t.kind} = 'hyperframes'`),
])

export const hyperframeRevisions = pgTable('hyperframe_revisions', {
  id: id(),
  videoOrigin: uuid('video_origin'),
  importedClipId: uuid('imported_clip_id').references((): AnyPgColumn => clips.id, { onDelete: 'cascade' }),
  projectId: uuid('project_id').notNull().references(() => hyperframeProjects.projectId, { onDelete: 'cascade' }),
  number: integer('number').notNull(),
  parentRevisionId: uuid('parent_revision_id'),
  retryOfRevisionId: uuid('retry_of_revision_id'),
  input: jsonb('input').notNull(),
  starter: jsonb('starter'),
  resolvedStyle: jsonb('resolved_style'),
  sourceStatus: text('source_status').notNull().default('pending'),
  renderStatus: text('render_status').notNull().default('pending'),
  repairAttempt: integer('repair_attempt').notNull().default(0),
  candidateKey: text('candidate_key'),
  candidateHash: text('candidate_hash'),
  sourceKey: text('source_key'),
  sourceHash: text('source_hash'),
  posterKey: text('poster_key'),
  videoKey: text('video_key'),
  probe: jsonb('probe'),
  runtimeVersion: text('runtime_version'),
  provider: text('provider'),
  model: text('model'),
  errorCode: text('error_code'),
  errorMessage: text('error_message'),
  diagnostics: text('diagnostics'),
  createdAt: createdAt(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  unique('hyperframe_revisions_project_id_uniq').on(t.projectId, t.id),
  unique('hyperframe_revisions_number_uniq').on(t.projectId, t.number),
  uniqueIndex('hyperframe_revisions_imported_clip_uniq').on(t.importedClipId).where(sql`imported_clip_id is not null`),
  foreignKey({ columns: [t.projectId, t.parentRevisionId], foreignColumns: [t.projectId, t.id] }),
  foreignKey({ columns: [t.projectId, t.retryOfRevisionId], foreignColumns: [t.projectId, t.id] }),
  check('hyperframe_revisions_number_chk', sql`${t.number} > 0`),
  check('hyperframe_revisions_repair_chk', sql`${t.repairAttempt} between 0 and 1`),
  check('hyperframe_revisions_source_status_chk', sql`${t.sourceStatus} in ('pending','generating','validating','ready','failed')`),
  check('hyperframe_revisions_render_status_chk', sql`${t.renderStatus} in ('pending','rendering','ready','failed')`),
  check('hyperframe_revisions_source_ready_chk', sql`${t.sourceStatus} <> 'ready' or (${t.sourceKey} is not null and ${t.sourceHash} is not null and ${t.posterKey} is not null)`),
  check('hyperframe_revisions_render_ready_chk', sql`${t.renderStatus} <> 'ready' or (${t.sourceStatus} = 'ready' and ${t.videoKey} is not null and ${t.probe} is not null)`),
  check('hyperframe_revisions_imported_clip_chk', sql`${t.importedClipId} is null or (
    ${t.sourceStatus} = 'pending' and ${t.renderStatus} = 'pending'
    and ${t.candidateKey} is null and ${t.candidateHash} is null
    and ${t.sourceKey} is null and ${t.sourceHash} is null
    and ${t.posterKey} is null and ${t.videoKey} is null and ${t.probe} is null
  )`),
])

export const hyperframeGenerationRuns = pgTable('hyperframe_generation_runs', {
  id: id(),
  revisionId: uuid('revision_id').notNull().references(() => hyperframeRevisions.id, { onDelete: 'cascade' }),
  attempt: integer('attempt').notNull(),
  status: text('status').notNull().default('prepared'),
  responseKey: text('response_key'),
  responseHash: text('response_hash'),
  promptVersion: text('prompt_version'),
  inputHash: text('input_hash'),
  usage: jsonb('usage'),
  provider: text('provider'),
  model: text('model'),
  createdAt: createdAt(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  unique('hyperframe_generation_runs_attempt_uniq').on(t.revisionId, t.attempt),
  check('hyperframe_generation_runs_attempt_chk', sql`${t.attempt} between 0 and 1`),
  check('hyperframe_generation_runs_status_chk', sql`${t.status} in ('prepared','dispatched','responded','failed')`),
])

export const hyperframeRevisionInputs = pgTable('hyperframe_revision_inputs', {
  id: id(),
  projectId: uuid('project_id').notNull(),
  revisionId: uuid('revision_id').notNull(),
  assetId: uuid('asset_id'),
  path: text('path').notNull(),
  mimeType: text('mime_type').notNull(),
  snapshotKey: text('snapshot_key'),
  sha256: text('sha256'),
  bytes: bigint('bytes', { mode: 'number' }),
  holdUntil: timestamp('hold_until', { withTimezone: true }).default(sql`now() + interval '2 hours'`),
  createdAt: createdAt(),
}, t => [
  foreignKey({ columns: [t.projectId, t.revisionId], foreignColumns: [hyperframeRevisions.projectId, hyperframeRevisions.id] }).onDelete('cascade'),
  foreignKey({ columns: [t.projectId, t.assetId], foreignColumns: [mediaAssets.projectId, mediaAssets.id] }),
  unique('hyperframe_revision_inputs_path_uniq').on(t.revisionId, t.path),
  unique('hyperframe_revision_inputs_asset_uniq').on(t.revisionId, t.assetId),
  check('hyperframe_revision_inputs_mime_chk', sql`${t.mimeType} in ('image/png','image/jpeg','image/webp')`),
  check('hyperframe_revision_inputs_snapshot_chk', sql`${t.snapshotKey} is null or (${t.sha256} is not null and ${t.bytes} > 0)`),
  index('hyperframe_inputs_hold_idx').on(t.assetId, t.holdUntil).where(sql`snapshot_key is null`),
])

export const hyperframeRequests = pgTable('hyperframe_requests', {
  id: id(),
  userId: uuid('user_id').notNull().references(() => profiles.userId, { onDelete: 'cascade' }),
  requestKey: uuid('request_key').notNull(),
  action: text('action').notNull(),
  payloadHash: text('payload_hash').notNull(),
  projectId: uuid('project_id').references(() => projects.id, { onDelete: 'cascade' }),
  result: jsonb('result'),
  createdAt: createdAt(),
}, t => [unique('hyperframe_requests_key_uniq').on(t.userId, t.requestKey)])

export const clipSubmissionReceipts = pgTable('clip_submission_receipts', {
  userId: uuid('user_id').notNull().references(() => profiles.userId, { onDelete: 'cascade' }),
  requestKey: uuid('request_key').notNull(),
  payloadHash: text('payload_hash').notNull(),
  projectId: uuid('project_id'),
  jobId: uuid('job_id'),
  createdAt: createdAt(),
}, t => [
  primaryKey({ name: 'clip_submission_receipts_pkey', columns: [t.userId, t.requestKey] }),
  check('clip_submission_receipts_result_chk', sql`(${t.projectId} is null) = (${t.jobId} is null)`),
]).enableRLS()

export const hyperframeArtifactGc = pgTable('hyperframe_artifact_gc', {
  objectKey: text('object_key').primaryKey(),
  projectId: uuid('project_id').notNull(),
  deleteAfter: timestamp('delete_after', { withTimezone: true }),
  multipartUploadId: text('multipart_upload_id'),
  multipartPartBytes: integer('multipart_part_bytes'),
  createdAt: createdAt(),
}, t => [
  index('hyperframe_artifact_gc_due_idx').on(t.deleteAfter).where(sql`delete_after is not null`),
  check('hyperframe_artifact_gc_multipart_check', sql`
    (${t.multipartUploadId} is null and ${t.multipartPartBytes} is null) or
    (${t.multipartUploadId} is not null and ${t.multipartPartBytes} is not null
      and ${t.multipartPartBytes} >= 5242880 and ${t.deleteAfter} is not null)`),
])

export const hyperframeLayerScenes = pgTable('hyperframe_layer_scenes', {
  revisionId: uuid('revision_id').primaryKey(),
  projectId: uuid('project_id').notNull(),
  document: jsonb('document').notNull(),
  pending: jsonb('pending').notNull().default([]),
  suggestions: jsonb('suggestions').notNull().default([]),
  touchedLayers: jsonb('touched_layers').notNull().default([]),
  layerEditSequences: jsonb('layer_edit_sequences').notNull().default({}),
  editVersion: integer('edit_version').notNull().default(0),
  sequence: bigint('sequence', { mode: 'number' }).notNull().default(0),
  state: text('state').notNull().default('ready'),
  errorMessage: text('error_message'),
  updatedAt: updatedAt().notNull().defaultNow(),
}, t => [
  foreignKey({ columns: [t.projectId, t.revisionId], foreignColumns: [hyperframeRevisions.projectId, hyperframeRevisions.id] }).onDelete('cascade'),
  check('hyperframe_layer_scenes_edit_version_check', sql`${t.editVersion} >= 0`),
  check('hyperframe_layer_scenes_sequence_check', sql`${t.sequence} >= 0`),
  check('hyperframe_layer_scenes_state_check', sql`${t.state} in ('pending','generating','ready','failed')`),
  check('hyperframe_layer_scenes_check', sql`jsonb_typeof(${t.document}) = 'object' and jsonb_typeof(${t.pending}) = 'array'
    and jsonb_typeof(${t.suggestions}) = 'array' and jsonb_typeof(${t.touchedLayers}) = 'array' and jsonb_typeof(${t.layerEditSequences}) = 'object'`),
]).enableRLS()

export const generationPolicy = pgTable('generation_policy', {
  singleton: boolean('singleton').primaryKey().default(true),
  version: integer('version').notNull().default(1),
  settings: jsonb('settings').notNull(),
  updatedAt: updatedAt().notNull().defaultNow(),
}).enableRLS()

export const generationPeriods = pgTable('generation_periods', {
  starts: timestamp('starts', { withTimezone: true }).primaryKey(),
  ends: timestamp('ends', { withTimezone: true }).notNull().unique(),
  zone: text('zone').notNull(),
  proxyBytes: bigint('proxy_bytes', { mode: 'number' }).notNull().default(0),
}).enableRLS()

export const generationHistory = pgTable('generation_history', {
  version: integer('version').primaryKey(),
  actor: uuid('actor').notNull(),
  changedAt: timestamp('changed_at', { withTimezone: true }).notNull().defaultNow(),
  beforeSettings: jsonb('before_settings').notNull(),
  afterSettings: jsonb('after_settings').notNull(),
}).enableRLS()

export const generationAlerts = pgTable('generation_alerts', {
  id: id(),
  period: timestamp('period', { withTimezone: true }).notNull(),
  threshold: integer('threshold').notNull(),
  completed: integer('completed').notNull(),
  cap: integer('cap').notNull(),
  createdAt: createdAt(),
  acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }),
}, t => [unique().on(t.period, t.threshold)]).enableRLS()

export const generationUsage = pgTable('generation_usage', {
  runId: uuid('run_id').primaryKey(),
  ownerId: uuid('owner_id').notNull(),
  origin: uuid('origin').notNull(),
  period: timestamp('period', { withTimezone: true }).notNull(),
  isVideo: boolean('is_video').notNull(),
  exempt: boolean('exempt').notNull().default(false),
  status: text('status').notNull(),
  version: integer('version').notNull(),
  tokenLimit: integer('token_limit').notNull(),
  createdAt: createdAt(),
}, t => [
  index('generation_month').on(t.period, t.ownerId, t.status).where(sql`is_video and status <> 'failed'`),
  index('generation_origin').on(t.origin, t.isVideo, t.status),
  index('generation_burst').on(t.ownerId, t.createdAt),
  uniqueIndex('generation_first').on(t.origin).where(sql`is_video and status <> 'failed'`),
]).enableRLS()

export const generationCalls = pgTable('generation_calls', {
  id: id(),
  runId: uuid('run_id').notNull().references(() => generationUsage.runId),
  tokens: integer('tokens').notNull(),
  estimated: boolean('estimated').notNull().default(true),
  refused: boolean('refused').notNull().default(false),
  createdAt: createdAt(),
}, t => [index('generation_call_run').on(t.runId)]).enableRLS()

export const generationBursts = pgTable('generation_bursts', {
  bucket: text('bucket').primaryKey(),
  expires: timestamp('expires', { withTimezone: true }).notNull(),
  hits: integer('hits').notNull(),
}, t => [index('generation_bursts_expiry').on(t.expires)]).enableRLS()

export const hyperframeLayerRuns = pgTable('hyperframe_layer_runs', {
  id: uuid('id').primaryKey(),
  projectId: uuid('project_id').notNull(),
  revisionId: uuid('revision_id').notNull().references(() => hyperframeLayerScenes.revisionId, { onDelete: 'cascade' }),
  ordinal: bigint('ordinal', { mode: 'number' }).notNull(),
  targetId: text('target_id'),
  request: jsonb('request').notNull(),
  status: text('status').notNull().default('queued'),
  errorMessage: text('error_message'),
  createdAt: createdAt(),
}, t => [
  foreignKey({ columns: [t.projectId, t.revisionId], foreignColumns: [hyperframeRevisions.projectId, hyperframeRevisions.id] }).onDelete('cascade'),
  unique('hyperframe_layer_runs_revision_id_ordinal_key').on(t.revisionId, t.ordinal),
  index('hyperframe_layer_runs_target_idx').on(t.revisionId, t.targetId, t.ordinal.desc()),
  check('hyperframe_layer_runs_status_check', sql`${t.status} in ('queued','running','done','failed')`),
]).enableRLS()

export const hyperframeLayerRunAttempts = pgTable('hyperframe_layer_run_attempts', {
  runId: uuid('run_id').notNull().references(() => hyperframeLayerRuns.id, { onDelete: 'cascade' }),
  attempt: integer('attempt').notNull(),
  mode: text('mode').notNull(),
  preset: boolean('preset').notNull(),
  hasMedia: boolean('has_media').notNull(),
  queuedAt: timestamp('queued_at', { withTimezone: true }).notNull(),
  claimedAt: timestamp('claimed_at', { withTimezone: true }),
  mediaStartedAt: timestamp('media_started_at', { withTimezone: true }),
  mediaPreparedAt: timestamp('media_prepared_at', { withTimezone: true }),
  dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
  firstContentAt: timestamp('first_content_at', { withTimezone: true }),
  firstReadyAt: timestamp('first_ready_at', { withTimezone: true }),
  promptBytes: integer('prompt_bytes'),
  slots: jsonb('slots'),
  readyCount: integer('ready_count').notNull().default(0),
  updatedAt: updatedAt().notNull().default(sql`clock_timestamp()`),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  outcome: text('outcome'),
  etaLowerAt: timestamp('eta_lower_at', { withTimezone: true }),
  etaUpperAt: timestamp('eta_upper_at', { withTimezone: true }),
  lunaEstimateAt: timestamp('luna_estimate_at', { withTimezone: true }),
  lunaLowerAt: timestamp('luna_lower_at', { withTimezone: true }),
  lunaUpperAt: timestamp('luna_upper_at', { withTimezone: true }),
}, t => [
  primaryKey({ columns: [t.runId, t.attempt] }),
  check('hyperframe_layer_run_attempts_attempt_check', sql`${t.attempt} > 0`),
  check('hyperframe_layer_run_attempts_mode_check', sql`${t.mode} in ('scene','new','change')`),
  check('hyperframe_layer_run_attempts_prompt_bytes_check', sql`${t.promptBytes} >= 0`),
  check('hyperframe_layer_run_attempts_slots_check', sql`jsonb_typeof(${t.slots}) = 'array'`),
  check('hyperframe_layer_run_attempts_ready_count_check', sql`${t.readyCount} >= 0`),
  check('hyperframe_layer_run_attempts_outcome_check', sql`${t.outcome} in ('completed','failed','superseded')`),
  index('hyperframe_layer_generation_cohort_idx').on(t.mode,t.preset,t.hasMedia,t.finishedAt.desc()).where(sql`${t.outcome}='completed'`),
]).enableRLS()

export const hyperframeExports = pgTable('hyperframe_exports', {
  id: uuid('id').primaryKey(),
  projectId: uuid('project_id').notNull(),
  userId: uuid('user_id').notNull(),
  revisionId: uuid('revision_id').notNull(),
  clipId: uuid('clip_id').references((): AnyPgColumn => clips.id, { onDelete: 'set null' }),
  kind: text('kind').notNull(),
  label: text('label').notNull(),
  snapshot: jsonb('snapshot').notNull(),
  contentHash: text('content_hash').notNull(),
  status: text('status').notNull(),
  attempt: integer('attempt').notNull().default(1),
  browserLayerExport: boolean('browser_layer_export').notNull().default(false),
  browserLeaseId: uuid('browser_lease_id'),
  browserLeaseExpiresAt: timestamp('browser_lease_expires_at', { withTimezone: true }),
  stagingKey: text('staging_key'),
  videoKey: text('video_key'),
  bytes: bigint('bytes', { mode: 'number' }),
  sha256: text('sha256'),
  probe: jsonb('probe'),
  errorMessage: text('error_message'),
  createdAt: createdAt(),
  completedAt: timestamp('completed_at', { withTimezone: true }),
}, t => [
  foreignKey({ columns: [t.projectId, t.userId], foreignColumns: [projects.id, projects.userId] }).onDelete('cascade'),
  foreignKey({ columns: [t.projectId, t.revisionId], foreignColumns: [hyperframeRevisions.projectId, hyperframeRevisions.id] }).onDelete('cascade'),
  unique('hyperframe_exports_project_id_id_key').on(t.projectId, t.id),
  check('hyperframe_exports_kind_check', sql`${t.kind} in ('layers','timeline')`),
  check('hyperframe_exports_content_hash_check', sql`${t.contentHash} ~ '^[a-f0-9]{64}$'`),
  check('hyperframe_exports_status_check', sql`${t.status} in ('queued','rendering','uploading','ready','failed')`),
  check('hyperframe_exports_attempt_check', sql`${t.attempt} > 0`),
  check('hyperframe_browser_lease_chk', sql`(${t.browserLeaseId} is null) = (${t.browserLeaseExpiresAt} is null)
    and (${t.browserLeaseId} is null or (${t.browserLayerExport} and ${t.kind} = 'layers'))`),
  check('hyperframe_exports_check', sql`${t.status} <> 'ready' or (${t.videoKey} is not null and ${t.bytes} > 0
    and ${t.sha256} ~ '^[a-f0-9]{64}$' and ${t.probe} is not null and ${t.completedAt} is not null)`),
  index('hyperframe_exports_shelf_idx').on(t.userId, t.completedAt.desc()).where(sql`status = 'ready'`),
  uniqueIndex('hyperframe_exports_layer_snapshot_idx').on(t.revisionId, t.contentHash).where(sql`kind = 'layers'`),
]).enableRLS()

export const clipSceneSources = pgTable('clip_scene_sources', {
  id: id(),
  clipId: uuid('clip_id').notNull().references(() => clips.id, { onDelete: 'cascade' }),
  requestKey: uuid('request_key').notNull(),
  originKind: text('origin_kind').notNull(),
  originId: uuid('origin_id').notNull(),
  groupId: text('group_id'),
  document: jsonb('document').notNull(),
  images: jsonb('images').notNull().default({}),
  ready: boolean('ready').notNull().default(false),
}, t => [unique().on(t.clipId, t.requestKey), check('clip_scene_sources_origin_kind_check', sql`${t.originKind} in ('revision','export')`)]).enableRLS()
