import type { Sql } from 'postgres'
import type { ArtifactStorage } from './storage'

export async function cleanArtifacts(sql: Sql, storage: ArtifactStorage): Promise<number> {
  return sql.begin(async tx => {
    const rows = await tx`select object_key from hyperframe_artifact_gc where delete_after <= now() order by delete_after for update skip locked limit 25`
    for (const row of rows) {
      await storage.delete(String(row.object_key))
      await tx`delete from hyperframe_artifact_gc where object_key = ${row.object_key}`
    }
    return rows.length
  }) as Promise<number>
}
