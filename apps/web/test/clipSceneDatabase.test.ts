import { readFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { expect, test, vi } from 'vitest'
import { createComposition, makeLayer } from '../../../packages/hyperframes/src/layers'
import { DEFAULT_OUTPUT } from '../../../packages/hyperframes/src/contracts'
import { listSceneSources, pinSceneSource, deliverSceneImage } from '../lib/clipSceneSources'

const storage = vi.hoisted(() => new Map<string, Buffer>())
vi.mock('../lib/r2', () => ({
  readR2Bytes: (key: string) => {
    const bytes = storage.get(key)
    if (!bytes) throw Error('Missing object')
    return bytes
  },
  putPrivateR2Bytes: (key: string, bytes: Buffer) => storage.set(key, bytes),
}))
vi.mock('../lib/mediaDelivery', () => ({
  deliverMedia: (_request: Request, file: { key: string }) => new Response(storage.get(file.key)!.toString()),
}))

// The connection must point to a disposable local PostgreSQL instance.
const url = process.env.KLIPMATIC_SCENE_TEST_DB ?? process.env.TEST_DATABASE_URL
test.skipIf(!url)(
  'pins survive retries, changing source revisions and source deletion',
  async () => {
    if (!['localhost', '127.0.0.1'].includes(new URL(url!).hostname)) throw Error('Use a local fixture database.')
    const schema = 'scene_test_' + randomUUID().replaceAll('-', '')
    const admin = postgres(url!, { max: 1 })
    const db = postgres(url!, { connection: { search_path: schema }, onnotice: () => {} })
    const [owner, other, src, dest, clip, rev, exp, img, img2] = Array.from({ length: 9 }, () => randomUUID()) as [
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
    ]
    const doc = {
      ...createComposition(DEFAULT_OUTPUT),
      layers: [img, img2].map((assetId, index) => ({ ...makeLayer('image', 'image' + index, 0, 80), assetId })),
    }
    try {
      await admin.unsafe('create schema ' + schema)
      await db.unsafe(`create table projects(id uuid primary key,user_id uuid,title text);
      create table clips(id uuid primary key,project_id uuid references projects on delete cascade);
      create table hyperframe_revisions(id uuid primary key,number integer);
      create table hyperframe_layer_scenes(project_id uuid,revision_id uuid,document jsonb);
      create table hyperframe_exports(id uuid,project_id uuid,revision_id uuid,user_id uuid,kind text,status text,label text,snapshot jsonb);
      create table hyperframe_revision_inputs(project_id uuid,revision_id uuid,path text,snapshot_key text,bytes integer,mime_type text,sha256 text);
      create table hyperframe_artifact_gc(object_key text primary key,project_id uuid,delete_after timestamptz)`)
      const migration = await readFile(
        new URL('../../../packages/db/migrations/0023_clip_scene_sources.sql', import.meta.url),
        'utf8',
      )
      await db.unsafe(migration)
      await db.unsafe(migration)
      await db`insert into projects values (${src},${owner},'Source'),(${dest},${owner},'Footage')`
      await db`insert into clips values (${clip},${dest})`
      await db`insert into hyperframe_revisions values (${rev},1)`
      await db`insert into hyperframe_layer_scenes values (${src},${rev},${db.json(JSON.parse(JSON.stringify(doc)))})`
      await db`insert into hyperframe_exports values (${exp},${src},${rev},${owner},'timeline','ready','Flat',null)`
      for (const asset of [img, img2])
        await db`insert into hyperframe_revision_inputs values
      (${src},${rev},${'assets/' + asset + '.png'},${asset},${asset.length},'image/png',${createHash('sha256').update(asset).digest('hex')})`
      const input = { kind: 'revision', id: rev, requestKey: randomUUID() }
      expect((await listSceneSources(db, owner, clip)).map((source) => source.id)).toEqual([rev])
      await expect(pinSceneSource(db, other, clip, input)).rejects.toThrow()
      storage.set(img, Buffer.from(img))
      await expect(pinSceneSource(db, owner, clip, input)).rejects.toThrow()
      expect(await db`select id from clip_scene_sources where ready`).toHaveLength(0)
      expect(await db`select object_key from hyperframe_artifact_gc where delete_after is not null`).toHaveLength(
        2,
      )
      await db`update hyperframe_layer_scenes set document='{}'`
      storage.set(img2, Buffer.from(img2))
      const [first, retry] = await Promise.all([
        pinSceneSource(db, owner, clip, input),
        pinSceneSource(db, owner, clip, input),
      ])
      expect(first.sourceId).toBe(retry.sourceId)
      expect(first.document.layers).toHaveLength(2)
      await expect(pinSceneSource(db, owner, clip, { ...input, id: exp })).rejects.toThrow()
      await db`delete from projects where id=${src}`
      storage.delete(img)
      const request = new Request('http://localhost/')
      await expect((await deliverSceneImage(db, owner, clip, first.sourceId, img, request)).text()).resolves.toBe(
        img,
      )
      await expect(deliverSceneImage(db, other, clip, first.sourceId, img, request)).rejects.toThrow()
      await db`delete from clips where id=${clip}`
      expect(await db`select object_key from hyperframe_artifact_gc where delete_after<=now()`).toHaveLength(2)
    } finally {
      await db.end()
      await admin.unsafe('drop schema ' + schema + ' cascade')
      await admin.end()
      storage.clear()
    }
  },
  60000,
)
