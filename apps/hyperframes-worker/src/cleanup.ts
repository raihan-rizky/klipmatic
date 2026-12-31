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
    const stranded = await tx`select e.id from hyperframe_exports e
      where e.kind='timeline' and e.status='uploading' and not exists (
        select 1 from hyperframe_artifact_gc g where g.object_key=e.staging_key
      )
      order by e.created_at, e.id limit 25 for update of e skip locked`
    if (stranded.length) {
      await tx`update hyperframe_exports e set status='failed', staging_key=null
        where e.id in ${tx(stranded.map(row => row.id))} and not exists (
          select 1 from hyperframe_artifact_gc g where g.object_key=e.staging_key
        )`
    }
    return rows.length
  }) as Promise<number>
}
