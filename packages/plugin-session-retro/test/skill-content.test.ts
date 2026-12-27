import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const skill = readFileSync(join(packageDir, 'assets', 'session-retro', 'SKILL.md'), 'utf8')
/** Prose is wrapped for readability; phrases are matched with whitespace collapsed. */
const prose = skill.split(/\s+/).filter(Boolean).join(' ')

describe('session-retro skill content', () => {
  it('has a named section for every part of the method', () => {
    for (const section of [
      'When to use it',
      'Preflight',
      'The window',
      'Evidence',
      'Synthesis',
      'Existing ideas and ownership',
      'The issue template',
      'Unsafe or underspecified ideas',
      'Publication',
      'Recurrence and priority',
      'Quiet windows',
      'The cap and overflow',
      'Report',
      'Recovery',
      'Safety',
    ]) {
      expect(skill, section).toContain(`## ${section}`)
    }
  })

  it('runs the checked preflight and stops with its remedy before any public write', () => {
    expect(prose).toContain('session_retro_publish(action: "preflight"')
    expect(prose).toContain('Stop before any public write when it reports a failure')
    expect(prose).toContain('print its one-line remedy verbatim')
    expect(prose).toContain('The tool throws that remedy and sends no write')
    expect(prose).toContain('a successful preflight returns JSON with the frozen window')
    expect(prose).toContain('Preflight writes nothing to GitHub and no tracked file')
    expect(prose).toContain('freezes the pending window in the private progress')
    expect(prose).toContain('`retro`, `retro:repeat`, and `retro:hot`')
    expect(prose).toContain('no checkout needs a copied `scripts/session-retro.ts`')
    expect(prose).toContain('Every read and write is authored by the GitHub App, not the owner')
    expect(prose).toContain('mints a short-lived installation token')
    expect(prose).toContain('the tool refuses the call with that one remedy and sends nothing')
    expect(prose).toContain("never fall back to the owner's `gh` login")
  })

  it('freezes one window, reuses a pending window, and covers retained history first', () => {
    expect(prose).toContain('The first run covers all retained eligible history')
    expect(prose).toContain("previous window's upper cutoff, now - 24 hours")
    expect(prose).toContain('A missed invocation extends the next window')
    expect(prose).toContain('Private progress lives under `.dsh/session-retro/`')
    expect(prose).toContain('It never holds candidate text or an idea backlog')
  })

  it('takes one bounded digest and never asks for a transcript', () => {
    expect(prose).toContain('Call the tool once per window')
    expect(prose).toContain('On the first run omit `since`, because `window.from` is null')
    expect(prose).toContain('on every later run pass `window.from` as `since`')
    expect(prose).toContain(
      'session_retro_evidence(since: <window.from>, until: <window.to>, processed: <preflight processed>, root: <main checkout>)',
    )
    expect(prose).toContain('The tool returns the bounded digest')
    expect(prose).toContain(
      'positions never enter the model text and the plan needs no `processed` map',
    )
    expect(prose).toContain('The digest is the only session evidence you receive')
    expect(prose).toContain('Read it once.')
    expect(prose).toContain('Do not search the session corpus yourself')
    expect(prose).toContain('do not ask for a transcript')
    expect(prose).toContain('`complete` and `gaps`')
    expect(prose).toContain('per source (`sessions`, `checkpoints`, `changes`)')
    expect(prose).not.toContain('undated')
    expect(prose).toContain('only aggregate counts, repository facts, and a synthetic')
    expect(prose).toContain('The publisher rejects any paired quotation')
  })

  it('requires one synthesis and refuses an aggregate as a proposal', () => {
    expect(prose).toContain('One synthesis over the whole digest')
    expect(prose).toContain(
      'the earliest practical intervention, its trigger, and the repository component it touches',
    )
    expect(prose).toContain('an acceptance check — a fixture or action and its expected result')
    expect(prose).toContain(
      'A count, a shared file, or a single excerpt alone never justifies a proposal',
    )
    expect(prose).toContain('an aggregate alone is not a proposal')
    expect(prose).toContain('Merge candidates with the same cause and intervention')
    expect(prose).toContain('Rank them by observed user impact')
  })

  it('reads the canonical inventory and blocks every create on an incomplete one', () => {
    expect(prose).toContain('session_retro_publish(action: "inventory"')
    expect(prose).toContain(
      'It returns every open and closed issue, including issues without `retro`',
    )
    expect(prose).toContain(
      'When `complete` is `false`, stop: a truncated inventory blocks every create.',
    )
  })

  it('deduplicates by hidden key and by meaning, including a comment-only match', () => {
    expect(skill).toContain('<!-- dsh-studio:retro-key=<key> -->')
    expect(prose).toContain('a different wording may keep the same key')
    expect(prose).toContain('a comment-only match')
    expect(prose).toContain('prevents creation; use that issue')
    expect(prose).toContain('compare the cause, the intervention, and the acceptance condition')
    expect(prose).toContain('a shared broad class or file is not a match')
  })

  it('checks active change ownership through Fixes and never creates for an owned idea', () => {
    expect(prose).toContain('Check active changes with `openspec list --json`')
    expect(prose).toContain('A `Refs` line alone does not establish ownership.')
    expect(prose).toContain('A candidate an active change already covers is not created')
    expect(prose).toContain('post one marked `tracked in <change>` comment there for this window')
    expect(prose).toContain(
      'When the owning change has no matching issue that can receive the comment, report the ownership privately and create no public destination.',
    )
    expect(prose).toContain('Creating a duplicate issue is forbidden.')
    expect(prose).toContain(
      'When several active changes name the candidate ambiguously, withhold it.',
    )
  })

  it('ships the five-section template, the synthetic example, and the hidden markers', () => {
    for (const field of ['What', 'Evidence', 'Proposed change', 'Acceptance', 'Environment']) {
      expect(skill, field).toMatch(new RegExp(`^\\| ${field} +\\|`, 'mu'))
    }
    expect(prose).toContain('The publisher appends the markers; do not add them yourself.')
    expect(prose).toContain('Use synthetic examples for session material')
    expect(prose).toContain('never quote a real session or name a foreign project')
    // A complete synthetic issue example proves the five sections without a
    // session quote; the skeleton and the example carry every heading.
    expect(prose).toContain('A complete synthetic example')
    for (const field of ['What', 'Evidence', 'Proposed change', 'Acceptance', 'Environment']) {
      const headings = skill.match(new RegExp(`^## ${field}$`, 'gmu')) ?? []
      expect(headings.length, field).toBeGreaterThanOrEqual(2)
    }
  })

  it('withholds unsafe or underspecified candidates instead of sanitizing away the facts', () => {
    expect(prose).toContain('Withhold a candidate instead of publishing when any of these is true')
    expect(prose).toContain(
      'the public facts require a session quote, a session identifier, an absolute machine path',
    )
    expect(prose).toContain('Report withheld candidates and the reason in the private run report.')
    expect(prose).toContain(
      'Sanitizing a candidate by deleting the facts needed to implement it is not publishing it.',
    )
  })

  it('routes every public write through the checked publisher and validates exact content', () => {
    expect(prose).toContain('session_retro_publish(action: "publish"')
    expect(prose).toContain(
      'Every public create, comment, label, close, and reopen goes through this publisher',
    )
    expect(prose).toContain('never call `gh issue create`')
    expect(prose).toContain(
      "The evidence tool stored this window's event positions privately; publication reads them",
    )
    expect(prose).toContain(
      'refuses a create whose body lacks a non-empty What, Evidence, Proposed change, Acceptance, or Environment section',
    )
    expect(prose).toContain('`scanMachinePaths`, `scanSecrets`')
    expect(prose).toContain('prints only the failing rule, never the rejected value')
    expect(prose).toContain(
      'The publisher reads the stored issue and comment back after every write',
    )
    expect(prose).toContain(
      'compares the full stored title, body, and marked comment text with the approved plan',
    )
    expect(prose).toContain(
      'Replaying a completed window creates no issue and posts no second comment.',
    )
    expect(prose).toContain(
      'read each created issue once and verify that all five sections are complete',
    )
    expect(prose).toContain(
      'the acceptance check runs from the issue and the tracked checkout alone',
    )
    expect(prose).toContain('never edit the issue with `gh` to repair it')
  })

  it('pins recurrence, priority labels, and the one-off close', () => {
    expect(prose).toContain('A second distinct observation window adds `retro:repeat`')
    expect(skill).toContain('<!-- dsh-studio:retro-window=<window> -->')
    expect(prose).toContain('The third distinct window also adds `retro:hot`')
    expect(prose).toContain(
      'Each later recurrence contributes at most one comment per issue and window.',
    )
    expect(prose).toContain('A closed issue that recurs is reopened')
    expect(prose).toContain('After four consecutive fully observed windows without recurrence')
    expect(prose).toContain('`retro:one-off`')
    expect(prose).toContain(
      'Only a successful window with `fullyObserved: true` can establish a quiet absence.',
    )
    expect(prose).toContain(
      'An empty successful window counts as quiet when the digest is complete.',
    )
    expect(prose).toContain('cannot close an issue and does not count as a quiet window')
    expect(prose).toContain(
      'An open issue awaiting release closeout recorded in the machine-local state is not counted as quiet or closed automatically',
    )
  })

  it('caps creates at the configured retro limit and never above three', () => {
    expect(prose).toContain('At most the configured retro cap of new issues per window')
    expect(prose).toContain('never more than three, including retries')
    expect(prose).toContain(
      'the publisher applies the smaller of `retro.cap` in `.dsh/backlog.json` and that global ceiling',
    )
    expect(prose).toContain('Count issues already created in the pending window against the cap.')
    expect(prose).toContain('Report every remaining candidate privately')
    expect(prose).toContain('never exceed the cap and never publish an overflow report')
  })

  it('reports privately and keeps the public write boundary', () => {
    expect(prose).toContain('End with a private report, not a public one')
    expect(prose).toContain(
      'The only public write scope is retro issues and their comments, labels, and open/closed state',
    )
    expect(prose).toContain('Never create an OpenSpec change')
    expect(prose).toContain('including hidden HTML comments')
    expect(prose).toContain("delete or disable the owner's Harness task")
  })

  it('documents recovery for a lost response, a partial write, and the publisher lock', () => {
    expect(prose).toContain('the publisher deletes the plan file after a successful publication.')
    expect(prose).toContain('An ambiguous `gh` create response may still have created the issue')
    expect(prose).toContain('the window marker prevents a duplicate comment')
    expect(prose).toContain('A stale publisher lock is a real overlap.')
    expect(prose).toContain(
      'If the private progress is lost, GitHub retains the backlog and occurrence history.',
    )
  })
})
