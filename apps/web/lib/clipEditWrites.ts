import type { EditSpecV3 } from '@klipmatic/engine'
import type { Sql } from 'postgres'
import type { ClipEditRevision } from './clipTypes'

export interface ClipUpdateInput {
  editSpec?: unknown
  expectedVersion?: unknown
  renderStatus?: unknown
}

export interface ClipUpdateResult extends ClipEditRevision {
  renderStatus: string
}

export class ClipNotFoundError extends Error {}

export class ClipEditVersionError extends Error {
  constructor() {
    super('Versi edit diperlukan untuk menyimpan perubahan.')
  }
}

export class ClipEditConflictError extends Error {
  constructor(readonly editVersion: number) {
    super('Versi klip sudah berubah. Buka versi tersimpan atau tinjau draf lokal.')
  }
}

export function requireClipEditVersion(version: unknown): number {
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 0 || version > 2_147_483_647) {
    throw new ClipEditVersionError()
  }
  return version
}

export async function writeClipEdit(sql: Sql, {
  userId,
  clipId,
  expectedVersion,
  editSpec,
  renderStatus,
  durationSec = null,
}: {
  userId: string
  clipId: string
  expectedVersion: number | null
  editSpec: EditSpecV3
  renderStatus: string
  durationSec?: number | null
}): Promise<ClipUpdateResult> {
  const hasEdit = expectedVersion !== null
  const specJson = sql.json(JSON.parse(JSON.stringify(editSpec)))
  const [updated] = await sql`
    update clips cl
       set edit_spec = case when ${hasEdit} then ${specJson}::jsonb else cl.edit_spec end,
           edit_version = cl.edit_version + ${hasEdit ? 1 : 0},
           duration_sec = coalesce(${durationSec}::numeric, cl.duration_sec),
           render_status = ${renderStatus},
           updated_at = now()
      from projects p
     where cl.id = ${clipId} and p.id = cl.project_id and p.user_id = ${userId}
       and (${expectedVersion}::integer is null or cl.edit_version = ${expectedVersion}::integer)
     returning cl.edit_version, cl.render_status`
  if (updated) return { editSpec, editVersion: updated.edit_version, renderStatus: updated.render_status }

  const [current] = await sql`
    select cl.edit_version, cl.render_status, cl.edit_spec = ${specJson}::jsonb as same_edit
      from clips cl join projects p on p.id = cl.project_id
     where cl.id = ${clipId} and p.user_id = ${userId}`
  if (!current) throw new ClipNotFoundError()
  // A retry can acknowledge the edit already saved by the immediately preceding request.
  if (expectedVersion !== null && current.edit_version === expectedVersion + 1 && current.same_edit) {
    return { editSpec, editVersion: current.edit_version, renderStatus: current.render_status }
  }
  throw new ClipEditConflictError(current.edit_version)
}
