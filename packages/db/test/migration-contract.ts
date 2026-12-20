import { is } from 'drizzle-orm'
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core'
import type postgres from 'postgres'
import * as schema from '../src/schema'

type Definition = Record<string, unknown>
export type Catalog = ReadonlyMap<string, Definition>

const sqlType = (value: string) => value.toLowerCase().replace(/\s*,\s*/g, ',')
const key = (table: string, kind: string, columns: readonly { name: string }[]) =>
  'key:' + table + ':' + kind + ':' + columns.map(column => column.name).join(',')

export function drizzleContract(): Catalog {
  const contract = new Map<string, Definition>()
  for (const table of Object.values(schema)) {
    if (!is(table, PgTable)) continue
    const config = getTableConfig(table)
    for (const column of config.columns) {
      contract.set('column:' + config.name + '.' + column.name, {
        type: sqlType(column.getSQLType()), notNull: column.notNull,
      })
      if (column.isUnique) contract.set(key(config.name, 'unique', [column]), {})
    }

    const inlinePrimary = config.columns.filter(column => column.primary)
    if (inlinePrimary.length) contract.set(key(config.name, 'primary', inlinePrimary), {})
    for (const primary of config.primaryKeys) contract.set(key(config.name, 'primary', primary.columns), {})
    for (const unique of config.uniqueConstraints) contract.set(key(config.name, 'unique', unique.columns), {})
    for (const reference of config.foreignKeys) {
      const { columns, foreignColumns, foreignTable } = reference.reference()
      const target = getTableConfig(foreignTable).name + '(' + foreignColumns.map(column => column.name).join(',') + ')'
      contract.set(key(config.name, 'foreign', columns) + '->' + target, {})
    }
    for (const { config: index } of config.indexes) {
      if (!index.unique) continue
      const names = index.columns.flatMap(column => 'name' in column && column.name ? [column.name] : [])
      const definition = names.length === index.columns.length ? { columns: names } : {}
      contract.set('unique-index:' + config.name + '.' + index.name, definition)
    }
  }
  return contract
}

export function assertColumnsAndKeys(expected: Catalog, actual: Catalog, phase: string) {
  const differences = []
  for (const [name, definition] of expected) {
    const observed = actual.get(name)
    if (!observed || Object.entries(definition).some(([field, value]) => JSON.stringify(observed[field]) !== JSON.stringify(value))) {
      differences.push(name + ' expected ' + JSON.stringify(definition) + ', observed ' + (observed ? JSON.stringify(observed) : 'missing'))
    }
  }
  if (differences.length) throw new Error(phase + ' differs from the application contract\n' + differences.join('\n'))
}

export function assertSameCatalog(expected: Catalog, actual: Catalog, phase: string) {
  const names = [...new Set([...expected.keys(), ...actual.keys()])].sort()
  for (const name of names) {
    const left = JSON.stringify(expected.get(name))
    const right = JSON.stringify(actual.get(name))
    if (left !== right) {
      throw new Error(phase + ' ' + name + ' expected ' + (left ?? 'missing') + ', observed ' + (right ?? 'missing'))
    }
  }
}

export async function readCatalog(db: postgres.Sql): Promise<Catalog> {
  const rows = await db<{ object: string; definition: Definition }[]>`
    with tables as (
      select c.* from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p')
    ), application_functions as (
      select p.* from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.prokind in ('f', 'p')
        and not exists (select 1 from pg_depend d
                        where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
    )
    select 'table:' || relname as object, jsonb_build_object(
      'rowSecurity', relrowsecurity, 'forceRowSecurity', relforcerowsecurity,
      'replicaIdentity', relreplident, 'owner', relowner::regrole::text,
      'grants', array(select item::text from unnest(coalesce(relacl, acldefault('r', relowner))) item order by item::text)
    ) as definition from tables
    union all
    select 'column:' || t.relname || '.' || a.attname, jsonb_build_object(
      'type', replace(format_type(a.atttypid, a.atttypmod), ', ', ','),
      'notNull', a.attnotnull, 'default', pg_get_expr(d.adbin, d.adrelid),
      'identity', a.attidentity, 'generated', a.attgenerated,
      'grants', array(select item::text from unnest(a.attacl) item order by item::text)
    ) from tables t join pg_attribute a on a.attrelid = t.oid
      left join pg_attrdef d on d.adrelid = t.oid and d.adnum = a.attnum
    where a.attnum > 0 and not a.attisdropped
    union all
    select 'constraint:' || t.relname || '.' || c.conname, jsonb_build_object(
      'sql', pg_get_constraintdef(c.oid), 'validated', c.convalidated
    ) from tables t join pg_constraint c on c.conrelid = t.oid
    union all
    select 'key:' || t.relname || ':' || case c.contype when 'p' then 'primary' when 'u' then 'unique' else 'foreign' end ||
      ':' || array_to_string(array(select a.attname from unnest(c.conkey) with ordinality col(attnum, ordinal)
        join pg_attribute a on a.attrelid = t.oid and a.attnum = col.attnum order by col.ordinal), ',') ||
      case when c.contype = 'f' then '->' || foreign_table.relname || '(' ||
        array_to_string(array(select a.attname from unnest(c.confkey) with ordinality col(attnum, ordinal)
          join pg_attribute a on a.attrelid = c.confrelid and a.attnum = col.attnum order by col.ordinal), ',') || ')'
        else '' end,
      '{}'::jsonb
    from tables t join pg_constraint c on c.conrelid = t.oid
      left join pg_class foreign_table on foreign_table.oid = c.confrelid
    where c.contype in ('p', 'u', 'f')
    union all
    select case when i.indisunique then 'unique-index:' else 'index:' end || t.relname || '.' || idx.relname,
      jsonb_build_object('sql', pg_get_indexdef(i.indexrelid), 'valid', i.indisvalid,
        'columns', array(select a.attname from unnest(i.indkey) with ordinality indexed(attnum, ordinal)
          left join pg_attribute a on a.attrelid = t.oid and a.attnum = indexed.attnum
          where indexed.ordinal <= i.indnkeyatts order by indexed.ordinal))
    from tables t join pg_index i on i.indrelid = t.oid join pg_class idx on idx.oid = i.indexrelid
    union all
    select 'function:' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')',
      jsonb_build_object('sql', pg_get_functiondef(p.oid), 'owner', p.proowner::regrole::text,
        'grants', array(select item::text from unnest(coalesce(p.proacl, acldefault('f', p.proowner))) item order by item::text))
    from application_functions p
    union all
    select 'trigger:' || n.nspname || '.' || c.relname || '.' || t.tgname,
      jsonb_build_object('sql', pg_get_triggerdef(t.oid), 'enabled', t.tgenabled)
    from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
    where not t.tgisinternal and (n.nspname = 'public' or t.tgfoid in (select oid from application_functions))
    union all
    select 'policy:' || tablename || '.' || policyname,
      jsonb_build_object('mode', permissive, 'roles', roles, 'command', cmd, 'using', qual, 'check', with_check)
    from pg_policies where schemaname = 'public'
    union all
    select 'publication:' || pubname || '.' || tablename, jsonb_build_object('columns', attnames, 'filter', rowfilter)
    from pg_publication_tables where schemaname = 'public'
    order by object
  `
  return new Map(rows.map(row => [row.object, row.definition]))
}
