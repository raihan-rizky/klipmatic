import { readFileSync } from 'node:fs'
import { test } from 'vitest'
import { freshDb } from './helpers'

test('failed Luna attempts release credit and a personal key can use the full pool', async () => {
  const sql = await freshDb()
  try {
    await sql.unsafe(readFileSync(new URL('./personalVideoFunding.sql', import.meta.url), 'utf8'))
  } finally { await sql.end() }
})
