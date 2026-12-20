import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import postgres from 'postgres'
import { assertColumnsAndKeys, assertSameCatalog, drizzleContract, readCatalog } from './migration-contract'

const owner = '00000000-0000-4000-8000-000000000001'
const outsider = '00000000-0000-4000-8000-000000000002'
const source = '00000000-0000-4000-8000-000000000003'
const project = '00000000-0000-4000-8000-000000000004'
const job = '00000000-0000-4000-8000-000000000005'
const payload = { marker: 'migration-fixture' }
const title = 'Project preserved during PostgreSQL upgrade'

type Migration = (revision: 'baseline' | 'candidate', url: URL) => void

async function bootstrap(db: postgres.Sql) {
  const authShim = await readFile(new URL('../sql/000_auth_shim.sql', import.meta.url), 'utf8')
  await db.unsafe(authShim)
  await db`create publication supabase_realtime`
}

async function seed(db: postgres.Sql) {
  await db`insert into auth.users (id, email) values
    (${owner}, 'migration-owner@test.invalid'), (${outsider}, 'migration-outsider@test.invalid')`
  await db`update profiles set display_name = 'Migration owner' where user_id = ${owner}`
  await db`insert into sources (id, kind, external_id, is_public, url_original, status)
    values (${source}, 'youtube', 'migration01', true, 'https://fixture.invalid/media', 'ready')`
  await db`insert into projects (id, user_id, source_id, kind, title)
    values (${project}, ${owner}, ${source}, 'clipper', ${title})`
  await db`insert into jobs (id, type, status, project_id, user_id, payload)
    values (${job}, 'ingest', 'queued', ${project}, ${owner}, ${db.json(payload)})`
}

async function assertSeeded(db: postgres.Sql, phase: string) {
  const [record] = await db`select j.type, j.status, j.payload, j.user_id, j.project_id, p.title, p.source_id, u.display_name
    from jobs j join projects p on p.id = j.project_id
      join profiles u on u.user_id = p.user_id
    where j.id = ${job} and p.user_id = ${owner}`
  if (record?.status !== 'queued' || record?.type !== 'ingest' || record?.payload?.marker !== payload.marker ||
      record.user_id !== owner || record.project_id !== project || record.source_id !== source ||
      record.title !== title || record.display_name !== 'Migration owner') {
    throw new Error(phase + ' changed the seeded owner, project, or queued job.')
  }
}

async function assertRealtimeSql(db: postgres.Sql, phase: string) {
  const [settings] = await db`select
    (select relreplident = 'f' and relrowsecurity from pg_class where oid = 'public.jobs'::regclass) as identity,
    exists(select 1 from pg_publication_tables
           where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'jobs'
             and rowfilter is null) as published,
    has_table_privilege('authenticated', 'public.jobs', 'SELECT') as permitted`
  if (!settings?.identity || !settings.published || !settings.permitted) {
    throw new Error(phase + ' jobs requires full replica identity, RLS, publication membership, and authenticated SELECT.')
  }
  for (const [user, expected] of [[owner, 1], [outsider, 0]] as const) {
    const visible = await db.begin(async tx => {
      await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: user, role: 'authenticated' })}, true)`
      await tx`set local role authenticated`
      return (await tx`select id from public.jobs where id = ${job}`).length
    })
    if (visible !== expected) throw new Error(phase + ' jobs RLS returned an unexpected result for the fixture account.')
  }
}

async function inspect(db: postgres.Sql, phase: string) {
  await assertSeeded(db, phase)
  await assertRealtimeSql(db, phase)
  const files = await readdir(new URL('../migrations/', import.meta.url))
  const expected = [...files.filter(name => name.endsWith('.sql')),
    '010_supabase_profiles.sql', '900_rls.sql', '910_realtime.sql'].sort()
  const recorded = (await db<{ name: string }[]>`select name from klipmatic_migrations.applied order by name`)
    .map(row => row.name)
  const missing = expected.filter(name => !recorded.includes(name))
  const unexpected = recorded.filter(name => !expected.includes(name))
  if (missing.length || unexpected.length) {
    throw new Error(phase + ' migration ledger differs. Missing ' + missing.join(', ') + '. Unexpected ' + unexpected.join(', '))
  }
  const catalog = await readCatalog(db)
  assertColumnsAndKeys(drizzleContract(), catalog, phase)
  return catalog
}

export async function verifyMigrationPair(connection: string, migrate: Migration) {
  const url = new URL(connection)
  if (url.protocol !== 'postgresql:' || url.hostname !== '127.0.0.1' || url.pathname !== '/postgres' ||
      url.username !== 'postgres' || url.search || url.hash) {
    throw new Error('Use the loopback disposable PostgreSQL server as postgres, connected to the postgres database.')
  }
  const admin = postgres(url.href, { max: 1, onnotice: () => {} })
  const created: string[] = []
  const clients: postgres.Sql[] = []
  try {
    await admin`
      do $$ begin
        create role authenticated nologin;
      exception when duplicate_object then null;
      end $$`
    const makeDatabase = async (purpose: string) => {
      const name = 'ci_migration_' + purpose + '_' + randomUUID().replaceAll('-', '')
      await admin`create database ${admin(name)}`
      created.push(name)
      const target = new URL(url)
      target.pathname = '/' + name
      const db = postgres(target.href, { max: 1, onnotice: () => {} })
      clients.push(db)
      await bootstrap(db)
      return { db, url: target }
    }

    const fresh = await makeDatabase('fresh')
    const upgrade = await makeDatabase('upgrade')
    migrate('candidate', fresh.url)
    await seed(fresh.db)
    const expected = await inspect(fresh.db, 'fresh install')
    migrate('baseline', upgrade.url)
    await seed(upgrade.db)

    for (const phase of ['seeded upgrade', 'migration retry']) {
      migrate('candidate', upgrade.url)
      assertSameCatalog(expected, await inspect(upgrade.db, phase), phase)
      console.log(phase + ' matched the fresh schema and preserved the queued job.')
    }
  } finally {
    try {
      await Promise.all(clients.map(client => client.end({ timeout: 3 })))
      for (const name of created) await admin`drop database ${admin(name)} with (force)`
    } finally {
      await admin.end({ timeout: 3 })
    }
  }
}

function migrateImage(image: string, url: URL) {
  const pg = {
    PGHOST: url.hostname,
    PGPORT: url.port || '5432',
    PGDATABASE: url.pathname.slice(1),
    PGUSER: url.username,
    PGPASSWORD: decodeURIComponent(url.password),
  }
  const run = spawnSync('docker', ['run', '--rm', '--network=host',
    ...Object.keys(pg).flatMap(key => ['--env', key]), image], {
    env: { ...process.env, ...pg }, encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (run.error || run.status !== 0) {
    throw new Error('Production migrator ' + image + ' failed for ' + pg.PGDATABASE + '\n' + (run.error?.message ?? run.stderr))
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [baseline, candidate] = process.argv.slice(2)
  if (!baseline || !candidate || !process.env.MIGRATION_DATABASE_URL) {
    throw new Error('Provide baseline and candidate migrator images and MIGRATION_DATABASE_URL.')
  }
  await verifyMigrationPair(process.env.MIGRATION_DATABASE_URL,
    (revision, target) => migrateImage(revision === 'baseline' ? baseline : candidate, target))
}
