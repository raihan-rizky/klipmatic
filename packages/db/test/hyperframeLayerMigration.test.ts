import { readFileSync } from 'node:fs'
import { afterAll, expect, test } from 'vitest'
import type postgres from 'postgres'
import { freshDb, makeUser } from './helpers'

let sql: postgres.Sql
afterAll(async () => { await sql?.end() })

test('old automatic jobs become validation while published videos and manual requests survive', async () => {
  sql = await freshDb('0008_')
  const owner = await makeUser(sql, 'layer-upgrade@example.test')
  const [project] = await sql`insert into projects (user_id,kind,title) values (${owner},'hyperframes','Upgrade') returning id`
  await sql`insert into hyperframe_projects (project_id) values (${project!.id})`
  const [automatic] = await sql`insert into hyperframe_revisions (project_id,number,input,render_status)
    values (${project!.id},1,'{}','rendering') returning id`
  const [published] = await sql`insert into hyperframe_revisions
    (project_id,number,input,source_status,render_status,source_key,source_hash,poster_key,video_key,probe)
    values (${project!.id},2,'{}','ready','ready','source.json',${'a'.repeat(64)},'poster.png','saved.mp4','{}') returning id`
  const auto = sql.json({ revision_id: automatic!.id, stage_key: 'candidate' })
  const manual = sql.json({ revision_id: automatic!.id, stage_key: 'manual', render_only: true })
  await sql`insert into jobs (type,status,payload,user_id,project_id,locked_by,locked_at,attempts,max_attempts) values
    ('hyperframes_render','running',${auto},${owner},${project!.id},'old-worker',now(),1,2),
    ('hyperframes_render','queued',${manual},${owner},${project!.id},null,null,0,2)`
  await sql.unsafe(readFileSync(new URL('../migrations/0008_hyperframe_layers.sql', import.meta.url), 'utf8'))
  const [old, explicit] = await sql`select type,status,locked_by,attempts,max_attempts from jobs order by payload->>'stage_key'`
  expect(old).toMatchObject({ type: 'hyperframes_validate', status: 'queued', locked_by: null, attempts: 0 })
  expect(explicit).toMatchObject({ type: 'hyperframes_render', status: 'queued', max_attempts: 1 })
  expect((await sql`select render_status from hyperframe_revisions where id=${automatic!.id}`)[0]!.render_status).toBe('pending')
  expect((await sql`select video_key from hyperframe_revisions where id=${published!.id}`)[0]!.video_key).toBe('saved.mp4')
  const [late] = await sql`insert into jobs (type,payload,user_id,project_id)
    values ('hyperframes_render',${sql.json({ revision_id: automatic!.id, stage_key: 'late-candidate' })},${owner},${project!.id}) returning type`
  expect(late!.type).toBe('hyperframes_validate')
}, 30_000)
