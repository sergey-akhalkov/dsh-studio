import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const contract = readFileSync(
  new URL('../assets/working-principles/contract.md', import.meta.url),
  'utf8',
)

describe('working-principles fallback prompt', () => {
  it('defers to an active workflow and keeps only the short guardrails', () => {
    expect(contract).toContain('Follow the guidance of an active workflow')
    expect(contract).toContain('Ask before expanding scope')
    expect(contract).toContain('material ambiguity')
    expect(contract).toContain('A claim needs evidence')
    expect(contract).toContain('Protect secrets and data')
  })

  it('does not carry removed orchestrator, goal, or review-engine instructions', () => {
    expect(contract).not.toContain('workflows')
    expect(contract).not.toContain('goal_creation_policy')
    expect(contract).not.toContain('review unit')
    expect(contract).not.toContain('PASS')
    expect(contract).not.toContain('checkpoint')
  })

  it('requires a fresh main before any code work', () => {
    expect(contract).toContain('Before any code work')
    expect(contract).toContain('fetch the latest main from origin')
    expect(contract).toContain('never from a stale main')
  })

  it('requires entering the created worktree, not only creating it', () => {
    expect(contract).toContain('`enter_worktree`')
    expect(contract).toContain('creating one is not entering')
  })

  it('states the code-first rule', () => {
    expect(contract).toContain('The code is the only source of truth')
    expect(contract).toContain('comment only the why')
  })

  it('tells agents to send finished artifacts to Telegram when the tool is available', () => {
    expect(contract).toContain('`telegram_send_file`')
    expect(contract).toContain('HTML reports, GIFs, screenshots')
    expect(contract).toContain('to Telegram before ending the turn')
  })
})
