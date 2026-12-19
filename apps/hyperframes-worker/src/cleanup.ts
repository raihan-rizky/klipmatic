import type { Sql } from 'postgres'
import type { ArtifactCleanupStorage } from './storage'

export async function cleanArtifacts(sql: Sql, storage: ArtifactCleanupStorage): Promise<number> {
  return sql.begin(async tx => {
    const rows = await tx`select object_key,multipart_upload_id from hyperframe_artifact_gc
      where delete_after <= now() order by delete_after for update skip locked limit 25`
    for (const row of rows) {
      if (row.multipart_upload_id) await storage.abortMultipart(String(row.object_key), String(row.multipart_upload_id))
      await storage.delete(String(row.object_key))
      await tx`delete from hyperframe_artifact_gc where object_key = ${row.object_key}`
    }
    return rows.length
  }) as Promise<number>
}
