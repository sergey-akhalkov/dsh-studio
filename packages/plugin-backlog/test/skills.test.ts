import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const packageDir = fileURLToPath(new URL('..', import.meta.url))

function skill(name: string): string {
  return readFileSync(join(packageDir, 'assets', name, 'SKILL.md'), 'utf8')
}

/** Prose is wrapped for readability; phrases are matched with whitespace collapsed. */
function prose(text: string): string {
  return text.split(/\s+/u).filter(Boolean).join(' ')
}

describe('backlog job skills', () => {
  it('rejects obsolete change quotas and two-approval archive instructions', () => {
    for (const name of [
      'backlog',
      'backlog-proposal',
      'backlog-implementation',
      'backlog-monitor',
    ]) {
      const text = prose(skill(name))
      expect(text).not.toContain('per-run cap')
      expect(text).not.toContain('compose the capped batch')
      expect(text).not.toContain('at most the cap')
      expect(text).not.toContain('H2 approval are the merge permission')
      expect(text).not.toContain("waits for the owner's `APPROVED` review on H2")
      expect(text).not.toContain('the implementation H1/H2 approvals')
      expect(text).not.toContain('separate archive-head approval')
      expect(text).not.toContain('separate `APPROVED` review')
      expect(text).not.toContain('archive-head approval')
    }
    for (const name of [
      'backlog',
      'backlog-proposal',
      'backlog-implementation',
      'backlog-monitor',
    ]) {
      const text = prose(skill(name))
      expect(text).toMatch(/openspec-(explore|propose|apply)/u)
      if (name === 'backlog-proposal') {
        expect(text).toContain('no per-run or change-count cap')
      }
      if (name === 'backlog-implementation') {
        expect(text).toContain('no change-count cap')
      }
    }
    expect(prose(skill('backlog'))).toMatch(
      /H1 approval remains valid.*without requesting a second owner approval/iu,
    )
    expect(prose(skill('backlog-implementation'))).toMatch(
      /without requesting a second owner approval of H2/iu,
    )
    expect(prose(skill('backlog-monitor'))).toMatch(
      /never presents H2 or asks for a second owner approval/iu,
    )
    expect(prose(skill('backlog'))).toContain('target: new_once')
    expect(prose(skill('backlog'))).toContain('sessionId')
  })

  it('proposal: approved-only selection, one plan PR per change, owner review approval', () => {
    const text = prose(skill('backlog-proposal'))
    expect(text).toContain('approved for work')
    expect(text).toContain(
      'Only an open issue with the approval label or an authenticated owner `openspec-propose` request can enter `candidates`',
    )
    expect(text).toContain('Every eligible issue is considered')
    expect(text).toContain('There is no per-run or change-count cap')
    expect(text).toContain(
      'Both participation grounds — the approval label and an explicit authenticated owner request — are selected',
    )
    expect(text).toContain('never set the approval label')
    expect(text).toContain(
      'turns one of them into a plan-only OpenSpec change on an app-authored pull request',
    )
    expect(text).toContain('One pull request per change.')
    expect(text).toContain('The owner approves with a standard GitHub APPROVED review')
    expect(text).toContain('definitionId: "spec-review"')
    expect(text).toContain('Only a current whole-spec `PASS` lets the pull request open')
    expect(text).toContain('exactly one standalone `Fixes #<n>` line per issue')
    expect(text).toContain('a body containing a GitHub issue-closing keyword')
    expect(text).toContain('backlog_proposal')
    expect(text).toContain('backlog_lock')
  })

  it('exploratory: read-only, bounded, P0-P3, timebox, evidence, publisher labels and cap', () => {
    const text = prose(skill('backlog-exploratory'))
    expect(text).toContain('read-only')
    expect(text).toContain('never edits the working tree')
    expect(text).toContain('never creates an OpenSpec change')
    expect(text).toContain('Pick one focus.')
    expect(text).toContain('Timebox.')
    expect(text).toContain('define the timebox duration and record its wall-clock stop time')
    expect(text).toContain('When the stop time is reached')
    expect(text).toContain('**P0**')
    expect(text).toContain('**P3**')
    expect(text).toContain('Reproduce before filing.')
    expect(text).toContain('backlog_publish(job: "exploratory"')
    expect(text).toContain('labels: ["priority:<n>"]')
    expect(text).toContain('Omit `occurrence` so the publisher uses this run')
    expect(text).toContain('never pass a fixed area key')
    expect(text).toContain('keeps the per-job cap')
    expect(text).toContain('up to the configured registry cap')
    expect(text).toContain('never publish an overflow issue beyond the configured cap')
    expect(text).not.toContain('never create a fourth')
    expect(text).toContain('remaining findings in the private run report')
    expect(text).toContain("Never add the owner's approval label.")
  })

  it('refactoring: read-only ranked register with evidence, risk, class, and the publisher', () => {
    const text = prose(skill('backlog-refactoring'))
    expect(text).toContain('read-only')
    expect(text).toContain('never edits a production file')
    expect(text).toContain('never creates an OpenSpec change')
    expect(text).toContain('Rank by evidence and return.')
    expect(text).toContain('the evidence')
    expect(text).toContain('the risk')
    expect(text).toContain('proposed class')
    expect(text).toContain('backlog_publish(job: "refactoring"')
    expect(text).toContain('keeps the per-job cap')
    expect(text).toContain('Findings beyond the cap go only into the private run report.')
    expect(text).toContain("Never add the owner's approval label")
  })

  it('retro: main-checkout root, preserved progress, bundled publisher, migration', () => {
    const text = prose(skill('backlog-retro'))
    expect(text).toContain('the owner main checkout')
    expect(text).toContain('Pass the evidence root the task prompt names as `root`')
    expect(text).toContain('session_retro_publish(action: "preflight", root: <main checkout>)')
    expect(text).toContain('session_retro_evidence(root: <main checkout>')
    expect(text).toContain('The backlog state stays in the automation checkout')
    expect(text).toContain('do not create a second publisher state')
    expect(text).toContain('a completed window resumes at the saved cutoff')
    expect(text).toContain('a pending retry reuses the pending window')
    expect(text).toContain('Never call `gh issue create`')
    expect(text).toContain('creates no OpenSpec change')
    // The migration gate: the daily task waits for the owner, and the run stops
    // while the old weekly task is active instead of publishing alongside it.
    expect(text).toContain('The bootstrap withholds the daily `Backlog: retro` task')
    expect(text).toContain('never edits, disables, or deletes it')
    expect(text).toContain('explicitly invokes the `session-retro` method')
    expect(text).toContain('merely mentions the `plugin-session-retro` package')
    expect(text).toContain('Before enabling the `retro` job and running bootstrap or sync')
    expect(text).toContain(
      'When the run finds the old task still active, stop the retrospective and report it once',
    )
    expect(text).toContain('an already-disabled old task is not a blocker')
    // The publisher freezes the configured cap at preflight under the global ceiling.
    expect(text).toContain(
      'the smaller of the `retro.cap` frozen at preflight and the global ceiling of three',
    )
    expect(text).toContain('counting the issues this window already created')
    // The automatic publication writes as the app.
    expect(text).toContain('mints the GitHub App installation token')
    expect(text).toContain("never writes with the owner's `gh` login")
  })

  it('dependency: research before prepare, evidence-bound decisions, retirement reuse, and completion', () => {
    const text = prose(skill('backlog-dependency-update'))
    expect(text).toContain('backlog_dependency')
    expect(text).toContain('action: "check"')
    expect(text).toContain('action: "prepare"')
    expect(text).toContain('action: "open"')
    expect(text).toContain('preserved: true')
    expect(text).toContain('do not call `prepare` or `open`')
    expect(text).toContain('upstream release notes, changelogs, documentation, or source diffs')
    expect(text).toContain('current value through the target')
    expect(text).toContain('supported versions, platforms, and bundle selections')
    expect(text).toContain('sources')
    expect(text).toContain('no-overlap')
    expect(text).toContain('retire')
    expect(text).toContain('retain')
    expect(text).toContain('demonstrated gap')
    expect(text).toContain('required workflow')
    expect(text).toContain('evidence')
    expect(text).toContain('separate OpenSpec change')
    expect(text).toContain('remove-nuphus-mcp-plugin')
    expect(text).toContain('never uninstall')
    expect(text).toContain('defer')
    expect(text).toContain('dependent rows')
    expect(text).toContain('stale')
    expect(text).toContain('even without a pull request')
    expect(text).toContain('never infers `no-overlap`')
    expect(text).toContain('assessments: []')
    expect(text).toContain(
      'finish without a pull request only when that result reports `completed: true`',
    )
    expect(text).toContain('carried gate failure')
    expect(text).toContain('changes documented behavior or a documented requirement')
    expect(text).toContain('mandatory and independent of `comparison`')
    expect(text).toContain('stop the entire automatic package before `prepare` and `open`')
    expect(text).toContain('do not treat a saved `no-overlap` assessment as permission to continue')
    expect(text).toContain('independent routine rows may proceed when `retire` already defers')
    expect(text).toContain('Route the behavior-changing update to the normal OpenSpec process')
    expect(text).toContain('Every finding object requires `capability`, `local`, `decision`')
    expect(text).toContain('`retire` additionally requires `replacement`')
    expect(text).toContain(
      '`retain` additionally requires the required workflow `gap` and `evidence`',
    )
    expect(text).toContain('adapter description')
    expect(text).toContain('refuses `huashu-design` readiness without this finding')
    expect(text).toContain('For `answer-me-with-html`, include one finding')
    expect(text).toContain('refuses `answer-me-with-html` readiness without this finding')
    expect(text).toContain('compatible maintenance classified as a patch')
    expect(text).not.toContain('A merged dependency pull request is not a release candidate')
    expect(text).toContain('APPROVED')
    expect(text).toContain('green')
    expect(text).toContain('no receipt')
    expect(text).toContain('never force-push')
    expect(text).toContain('backlog_monitor')
    expect(text).toContain('backlog_board')
    expect(text).toContain('backlog_publish')
    expect(text).toContain('README.md')
  })

  it('release: Host decisions, read-only planning, enabled gate, prohibited mutations, and notes rules', () => {
    const text = prose(skill('backlog-release'))
    for (const phrase of [
      'Host owns every release decision',
      'plan, prepare, publish, and status',
      'read-only planning',
      'When it is disabled, stop without initiating a release',
      'backlog_release',
      'docs/release-notes/v<V>.md',
      'English summary',
      'comparison link',
      'complete local release gate',
      'Never run `gh release create`',
      'Never override the Host version decision',
      'never edit the tracked notes file directly',
      'never pushes tags',
      'two-hour pending threshold',
      'issue #55',
    ]) {
      expect(text).toContain(phrase)
    }
  })

  it('implementation: shared planner, version policy, and open-release refusal while daily is enabled', () => {
    const text = prose(skill('backlog-implementation'))
    expect(text).toContain('shared daily release planner')
    expect(text).toContain('planReleaseWindow')
    expect(text).toContain('direct commits')
    expect(text).toContain('removed capability or requirement')
    expect(text).toContain('asks the owner for the major version')
    expect(text).toContain('While the daily `release` job is enabled')
    expect(text).toContain('`action: "open-release"` is rejected')
    expect(text).toContain('owner-controlled release pull request path remains usable')
  })

  it('monitor: read-only unfinished release observation, status reconciliation, two hours, and one escalation', () => {
    const text = prose(skill('backlog-monitor'))
    expect(text).toContain('Daily release observation is read-only')
    expect(text).toContain('backlog_release(action: "status")')
    expect(text).toContain(
      'without preparing, building, pushing, initiating a release, or merging a release pull request',
    )
    expect(text).toContain('two hours')
    expect(text).toContain('at most one escalation')
    expect(text).toContain('Disabling the release job stops new initiation')
  })

  it('monitor: names the real archive actions, runId, h1, and the dedicated change worktree', () => {
    const text = prose(skill('backlog-monitor'))
    expect(text).toContain('`action: "archive"`')
    expect(text).toContain('`action: "commit-archive"`')
    expect(text).not.toContain('`archive-prepare`')
    expect(text).not.toContain('`commit-archive` reads')
    expect(text).toContain('checkout-lock `runId` and the owner-approved `h1`')
    expect(text).toContain('the same `runId` and `h1`')
    expect(text).toContain('standard shell `openspec archive <name> --yes` in that change worktree')
    expect(text).toContain(
      'lets the Host read the whole-spec `PASS`, strict validation, and H1 adoption receipt there, never in the automation root',
    )
    expect(text).toContain(
      'Owner remarks stay in the decision but are neither delivered nor confirmed',
    )
    expect(text).toContain('not cleared by a CI result change')
  })

  it('implementation: separates reviewer waits from the checkout lock and keeps review evidence per change worktree', () => {
    const text = prose(skill('backlog-implementation'))
    expect(text).toContain(
      'Waiting for an owner or reviewer response never retains the checkout lock: release it before waiting on an independent review',
    )
    expect(text).toContain(
      "keep each change's task-review and integration-review evidence in its own change worktree, never shared between independent changes",
    )
    expect(text).toContain(
      'Run `openspec archive <name> --yes` in the dedicated change worktree, not the automation root',
    )
    expect(text).toContain(
      'H1 adoption receipt is issued and verified, never in the automation root',
    )
  })
})
