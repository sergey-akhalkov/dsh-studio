import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const contract = readFileSync(
  new URL('../assets/working-principles/contract.md', import.meta.url),
  'utf8',
)

describe('working-principles fallback contract', () => {
  it('stays within the working-principles raw budget', () => {
    const size = Buffer.byteLength(contract, 'utf8')
    expect(
      size,
      `${'@dsh-studio/plugin-working-principles'} working-principles contract is ${size} bytes; budget is 1860`,
    ).toBeLessThanOrEqual(1860)
  })

  it('contains only fallback rules, not removed OpenSpec or goal procedures', () => {
    expect(contract).toContain('Active workflow guidance')
    expect(contract).toContain('Stay within the task')
    expect(contract).toContain('checked artifact')
    expect(contract).toContain('isolated worktree')
    expect(contract).not.toContain(['workflows', '('].join(''))
    expect(contract).not.toContain('job_output')
    expect(contract).not.toContain('goal_creation_policy')
    expect(contract).not.toContain('work_checkpoint')
    expect(contract).not.toContain('one initial review')
  })

  it('keeps the compact blocker and goal rules inside the raw fallback contract', () => {
    expect(contract).toContain('Blocker: no authorized agent route remains')
    expect(contract).toContain('Findings, missing tests, FAIL, red CI')
    expect(contract).toContain('Keep goals for status/acks')
    expect(contract).toContain('resume validated-stop only after direct user confirmation')
  })
})
