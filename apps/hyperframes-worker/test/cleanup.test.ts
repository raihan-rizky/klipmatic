import { randomUUID } from 'node:crypto'
import type { Sql } from 'postgres'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { freshDb } from '../../../packages/db/test/helpers'
import { cleanArtifacts } from '../src/cleanup'

let sql: Sql
beforeAll(async () => { sql = await freshDb() }, 120_000)
afterAll(async () => { await sql?.end() })

test('aborts abandoned multipart uploads before deleting staging and retains live exports', async () => {
  const project = randomUUID()
  await sql`insert into hyperframe_artifact_gc (object_key,project_id,delete_after,multipart_upload_id,multipart_part_bytes) values
    ('abandoned',${project},now()-interval '1 hour','abandoned-upload',8388608),
    ('in-progress',${project},now()+interval '1 hour','in-progress-upload',8388608),
    ('published',${project},null,null,null),('ordinary-staging',${project},now(),null,null)`
  const storage = { abortMultipart: vi.fn().mockResolvedValue(undefined), delete: vi.fn().mockResolvedValue(undefined) }
  storage.abortMultipart.mockRejectedValueOnce(new Error('Temporary R2 error'))
  await expect(cleanArtifacts(sql, storage)).rejects.toThrow('Temporary R2 error')
  expect(storage.delete).not.toHaveBeenCalled()
  expect(await cleanArtifacts(sql, storage)).toBe(2)
  expect(storage.abortMultipart).toHaveBeenLastCalledWith('abandoned', 'abandoned-upload')
  expect(storage.delete.mock.calls).toEqual([['abandoned'], ['ordinary-staging']])
  expect(await sql`select object_key from hyperframe_artifact_gc order by object_key`).toEqual([
    { object_key: 'in-progress' }, { object_key: 'published' },
  ])
})
