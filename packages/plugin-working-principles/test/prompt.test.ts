import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const contract = readFileSync(
  new URL('../assets/working-principles/contract.md', import.meta.url),
  'utf8',
)

describe('working-principles fallback prompt', () => {
  it('defers to an active workflow and keeps only the short guardrails', () => {
    expect(contract).toContain('Active workflow guidance wins')
    expect(contract).toContain('ask before expanding scope')
    expect(contract).toContain('unverifiable choice changing scope or acceptance')
    expect(contract).toContain('Evidence: executed command or checked artifact')
    expect(contract).toContain('Protect secrets and data')
  })

  it('carves optional alpha tests and final RC releases out of external publication approval', () => {
    expect(contract).toContain(
      "publication outside the project's release flow, or irreversible choice",
    )
    expect(contract).toContain(
      'Optional alpha releases and final RC releases under that policy are authorized work',
    )
  })

  it('states the universal decision-question rule and its precedence', () => {
    expect(contract).toContain(
      'Active workflow guidance wins; fallback, except the decision-question rule below applies in every workflow and governs presentation of allowed questions.',
    )
    expect(contract).toContain(
      'an unverifiable choice changing scope or acceptance requires one focused question',
    )
    expect(contract).toContain(
      'Use `ask_user_question` when callable; self-contained card (user-requested batches may carry several)',
    )
    expect(contract).toContain('list usually 2–3 verified options with benefit/cost')
    expect(contract).toContain(
      'if a recommendation is grounded, put it first with `(Recommended)` and rationale',
    )
    expect(contract).toContain('omit ungrounded options or recommendation and invent neither')
    expect(contract).toContain('`multi_select` only for combinable choices; free text for unlisted')
    expect(contract).toContain(
      'Unsubmitted preselection, skip or `pending` is not an answer or consent',
    )
    expect(contract).toContain('Text fallback keeps the same structure; no new approvals')
  })

  it('defines a user-only blocker and non-blockers', () => {
    expect(contract).toContain('Blocker: no authorized agent route remains')
    expect(contract).toContain('direct user action or unique user knowledge/authority')
    expect(contract).toContain(
      'Findings, missing tests, FAIL, red CI, technical failures, dependencies, rate limits, owner pauses, round limits are not blockers',
    )
  })

  it('keeps goal reconciliation and validated-stop resume rules compact', () => {
    expect(contract).toContain('Keep goals for status/acks')
    expect(contract).toContain('edit only on new scope/constraints')
    expect(contract).toContain('keeping the original request where it still applies')
    expect(contract).toContain('complete satisfied auto-goals this turn')
    expect(contract).toContain(
      'resume validated-stop only after direct user confirmation that its dependency resolved',
    )
  })

  it('does not carry removed orchestrator, goal, or review-engine instructions', () => {
    expect(contract).not.toContain('workflows')
    expect(contract).not.toContain('goal_creation_policy')
    expect(contract).not.toContain('review unit')
    expect(contract).not.toContain('PASS')
    expect(contract).not.toContain('checkpoint')
  })

  it('requires a fresh main before any code work', () => {
    expect(contract).toContain('Before code work')
    expect(contract).toContain('fetch origin/main')
    expect(contract).toContain('work from it')
  })

  it('requires entering the created worktree, not only creating it', () => {
    expect(contract).toContain('`enter_worktree`')
    expect(contract).toContain('creating is not entering')
  })

  it('states the code-first rule', () => {
    expect(contract).toContain('Code is truth')
    expect(contract).toContain('comment only why')
  })

  it('tells agents to send finished artifacts to Telegram when the tool is available', () => {
    expect(contract).toContain('`telegram_send_file`')
    expect(contract).toContain('HTML reports, GIFs, videos, screenshots')
    expect(contract).toContain('to Telegram before ending the turn')
  })
})
