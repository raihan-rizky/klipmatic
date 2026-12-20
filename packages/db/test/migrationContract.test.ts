import { expect, test } from 'vitest'
import { assertColumnsAndKeys, assertSameCatalog, type Catalog } from './migration-contract'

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
  const expected = new Map(schema)
  expected.set('key:jobs:primary:id', {})
  const actual = new Map(expected)
  actual.set('policy:jobs.jobs_owner', { using: 'user_id = auth.uid()' })
  expect(() => assertColumnsAndKeys(expected, actual, 'fresh')).not.toThrow()
  actual.delete('key:jobs:primary:id')
  expect(() => assertColumnsAndKeys(expected, actual, 'fresh')).toThrow(/jobs:primary:id.*missing/)
})
