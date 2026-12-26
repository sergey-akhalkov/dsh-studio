import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const contract = readFileSync(
  new URL('../assets/working-principles/contract.md', import.meta.url),
  'utf8',
)

describe('working contract after the goal-loop simplification', () => {
  it('stays within the reviewed section budget', () => {
    expect(Buffer.byteLength(contract, 'utf8')).toBeLessThan(6_000)
  })

  it('describes the loop without the removed reviewer stack or checkpoint protocol', () => {
    expect(contract).toContain('{{goal_creation_policy}}')
    expect(contract).toContain('{{goal_default_on_pending}}{{goal_pending_policy}}')
    expect(contract).toContain('{{goal_completion_policy}}')
    expect(contract).not.toContain('work_checkpoint')
    expect(contract).not.toContain('goal-continuity')
    expect(contract).not.toContain('Goal Controller')
    expect(contract).not.toContain('goal_controller_propose_completion')
  })

  it('requires independent validation and following the returned plan', () => {
    expect(contract).toContain('only a proposal for an independent validator')
    expect(contract).toContain('A rejected stop returns a concrete continuation plan')
    expect(contract).toContain('Only the user can pause or stop the goal')
  })
})
