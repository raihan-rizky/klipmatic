import { expect, test } from 'vitest'
import { STARTERS, getStarter } from '../src/catalogue'
import { getGuidance } from '../src/guidance'
import { sha256 } from '../src/server'

test('all thirteen approved styles have versioned source guidance', () => {
  expect(STARTERS.map(style => style.id).sort()).toEqual(['biennale-yellow','blockframe','blue-professional','bold-poster','broadside','capsule','cartesian','cobalt-grid','code-editorial','coral','creative-mode','daisy-days','editorial-forest'])
  for (const style of STARTERS) {
    const guidance = getGuidance(style.id)
    expect(guidance.length).toBeGreaterThan(100)
    expect(sha256(guidance)).toBe(style.guidanceHash)
    expect(style.version).toBe('0.10.35')
    expect(style.source).toContain(`/${style.id}/FRAME.md`)
    expect(style.palette.length).toBeGreaterThanOrEqual(3)
    expect(style.fonts.length).toBeGreaterThan(0)
  }
  expect(getStarter(null)).toBeNull()
  expect(() => getStarter('not-a-starter')).toThrow()
})
