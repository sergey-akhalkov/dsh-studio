import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const contract = readFileSync(
  new URL('../assets/working-principles/contract.md', import.meta.url),
  'utf8',
)

describe('working-principles goal guidance', () => {
  it('keeps the goal variables in the always-on contract', () => {
    expect(contract).toContain('{{goal_creation_policy}}')
    expect(contract).toContain('{{goal_default_on_pending}}{{goal_pending_policy}}')
    expect(contract).toContain('{{goal_completion_policy}}')
  })

  it('turns a model stop into a validated proposal and continues after rejection', () => {
    expect(contract).toContain('{{goal_pending_policy}}')
    expect(contract).toContain('A pending owner question does not pause the goal')
    expect(contract).toContain('Follow it and change the failed approach')
    expect(contract).not.toContain('work_checkpoint')
    expect(contract).not.toContain('goal_controller_propose_completion')
  })
})
