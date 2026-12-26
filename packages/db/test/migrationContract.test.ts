import { expect, test } from 'vitest'
import { assertColumnsAndKeys, assertSameCatalog, drizzleContract, type Catalog } from './migration-contract'

const schema = new Map([
  ['column:jobs.id', { type: 'uuid', notNull: true }],
  ['column:jobs.project_id', { type: 'uuid', notNull: false }],
]) satisfies Catalog

test('two matching catalogs still fail if the app requires a missing column', () => {
  const fresh = new Map([['column:jobs.id', { type: 'uuid', notNull: true }]])
  const upgraded = new Map(fresh)
  expect(() => assertSameCatalog(fresh, upgraded, 'upgrade')).not.toThrow()
  expect(() => assertColumnsAndKeys(schema, upgraded, 'upgrade')).toThrow(/jobs\.project_id.*missing/)
})

test('a retry that changes a policy reports the affected object and its definition', () => {
  const before = new Map([['policy:jobs.owner', { using: 'user_id = auth.uid()' }]])
  const after = new Map([['policy:jobs.owner', { using: 'true' }]])
  expect(() => assertSameCatalog(before, after, 'retry')).toThrow(/jobs\.owner.*auth\.uid\(\).*true/)
})

test('app schema checks key membership and permits extra SQL-owned definitions', () => {
  const expected = new Map<string, Record<string, unknown>>(schema)
  expected.set('key:jobs:primary:id', {})
  const actual = new Map(expected)
  actual.set('policy:jobs.jobs_owner', { using: 'user_id = auth.uid()' })
  expect(() => assertColumnsAndKeys(expected, actual, 'fresh')).not.toThrow()
  actual.delete('key:jobs:primary:id')
  expect(() => assertColumnsAndKeys(expected, actual, 'fresh')).toThrow(/jobs:primary:id.*missing/)
})

test('a same-named unique index on the wrong columns fails the app contract', () => {
  const expected: Catalog = new Map([['unique-index:jobs.unique_job', { columns: ['project_id', 'id'] }]])
  const actual: Catalog = new Map([['unique-index:jobs.unique_job', { columns: ['user_id', 'id'] }]])
  expect(() => assertColumnsAndKeys(expected, actual, 'fresh')).toThrow(/jobs\.unique_job.*project_id.*user_id/)
  expect(() => assertColumnsAndKeys(expected, structuredClone(expected), 'fresh')).not.toThrow()
  expect(drizzleContract().get('unique-index:sources.sources_public_uniq')).toEqual({ columns: ['kind', 'external_id'] })
})

test('imported candidate revisions remain an optional unique link to clips', () => {
  const contract = drizzleContract()
  expect(contract.get('column:hyperframe_revisions.imported_clip_id')).toEqual({ type: 'uuid', notNull: false })
  expect(contract.get('unique-index:hyperframe_revisions.hyperframe_revisions_imported_clip_uniq')).toEqual({ columns: ['imported_clip_id'] })
  expect(contract.get('key:hyperframe_revisions:foreign:imported_clip_id->clips(id)')).toEqual({})
})
