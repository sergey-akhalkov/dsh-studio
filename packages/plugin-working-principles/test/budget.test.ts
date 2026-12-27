import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const contract = readFileSync(
  new URL('../assets/working-principles/contract.md', import.meta.url),
  'utf8',
)

describe('working-principles fallback contract', () => {
  it('stays within the shortened fallback budget', () => {
    expect(Buffer.byteLength(contract, 'utf8')).toBeLessThanOrEqual(1200)
  })

  it('contains only fallback rules, not removed OpenSpec or goal procedures', () => {
    expect(contract).toContain('active workflow')
    expect(contract).toContain("Stay within the user's request")
    expect(contract).toContain('observed result')
    expect(contract).toContain('isolated worktree')
    expect(contract).not.toContain(['workflows', '('].join(''))
    expect(contract).not.toContain('job_output')
    expect(contract).not.toContain('goal_creation_policy')
    expect(contract).not.toContain('work_checkpoint')
    expect(contract).not.toContain('one initial review')
  })
})
