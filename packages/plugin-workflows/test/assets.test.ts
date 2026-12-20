import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { readReviewInstruction } from '../src/host/review.ts'

const ROOT = join(fileURLToPath(new URL('..', import.meta.url)), '..', '..')
const SHIPPED = join(ROOT, 'packages/plugin-workflows/assets/reviews')
const IDS = ['review-spec', 'review-task', 'review-integration']
const instruction = (id: string): string => readFileSync(join(SHIPPED, `${id}.md`), 'utf8')
const flat = (text: string): string => text.replace(/\s+/gu, ' ')

describe('bundled review instructions', () => {
  it('ships the three ids with the P0/P1 rubric', () => {
    for (const id of IDS) {
      const text = readFileSync(join(SHIPPED, `${id}.md`), 'utf8')
      expect(text, id).toContain('P0')
      expect(text, id).toContain('P1')
      expect(text.toLowerCase(), id).toContain('class')
    }
  })

  it('ships the review posture in every instruction', () => {
    for (const id of IDS) {
      const text = readFileSync(join(SHIPPED, `${id}.md`), 'utf8')
      expect(text, id).toContain('## Review posture')
      expect(text, id).toContain('Do not ask the user')
      expect(text.replace(/\s+/gu, ' '), id).toContain('single fenced JSON block')
    }
  })

  it('calibrates review severity from the plan risk posture in every instruction', () => {
    for (const id of IDS) {
      const text = readFileSync(join(SHIPPED, `${id}.md`), 'utf8').replace(/\s+/gu, ' ')
      expect(text, id).toContain('## Risk posture')
      expect(text, id).toContain('design.md')
      expect(text, id).toContain('deployment and threat model')
      expect(text, id).toContain('data loss or security exposure')
      expect(text, id).toContain('inside the declared posture is P0')
      expect(text, id).toContain('outside it is P1')
      expect(text, id).toContain('same evidence and fix')
      expect(text, id).toContain('reported, never omitted')
      expect(text, id).toContain('absent section keeps the current conservative posture')
    }
  })

  it('reports a missing posture only for a destructive change in the spec review', () => {
    const spec = readFileSync(join(SHIPPED, 'review-spec.md'), 'utf8').replace(/\s+/gu, ' ')
    expect(spec).toContain('data-destructive')
    expect(spec).toContain('credential-handling')
    expect(spec).toContain('external-boundary')
    expect(spec).toContain('P1 `plan-shape` finding')
    expect(spec).toContain('raises no such finding')
    for (const id of ['review-task', 'review-integration']) {
      const text = readFileSync(join(SHIPPED, `${id}.md`), 'utf8')
      expect(text, id).not.toContain('data-destructive')
      expect(text, id).not.toContain('credential-handling')
      expect(text, id).not.toContain('external-boundary')
    }
  })

  it('documents the focused re-review confirmation contract', () => {
    const text = readFileSync(join(SHIPPED, 'review-task.md'), 'utf8')
    for (const phrase of [
      '## Previous findings',
      '## Changes since the last review',
      '"previous"',
      '"previousId"',
      'closed',
      'open',
    ]) {
      expect(text, phrase).toContain(phrase)
    }
  })

  it('documents the spec-less and finding-record scope in the whole-spec review', () => {
    const text = readFileSync(join(SHIPPED, 'review-spec.md'), 'utf8')
    for (const phrase of [
      'findings/**/*.md',
      'findings',
      'skip_specs: true',
      'proposal.md',
      'design.md',
      'tasks.md',
    ]) {
      expect(text, phrase).toContain(phrase)
    }
  })

  it('resolves the shipped instructions through their reader', () => {
    for (const id of IDS) {
      const text = readReviewInstruction(id)
      expect(text, id).toBe(readFileSync(join(SHIPPED, `${id}.md`), 'utf8'))
    }
  })

  it('ships only review instruction ids', () => {
    expect(readdirSync(SHIPPED).sort()).toEqual(IDS.map((id) => `${id}.md`).sort())
  })

  it('ships the simplicity-first posture and non-blocking advice in every instruction', () => {
    for (const id of IDS) {
      const text = flat(instruction(id))
      expect(text, id).toContain(
        'Review for the simplest sufficient solution that meets the approved requirements, preserves strict contracts, and handles supported failure paths reliably.',
      )
      expect(text, id).toContain(
        'Findings identify concrete defects and recommend repairs that address their causes.',
      )
      expect(text, id).toContain(
        'Optional simplification advice belongs in prose outside the verdict block; it is non-blocking: it creates no finding, changes no approval condition, expands no scope, and never requires another round.',
      )
      expect(text, id).toContain(
        'Never recommend removing required validation, error handling, or safety checks to simplify',
      )
    }
  })

  it('applies one evidence-based P0/P1 threshold and conservative fallback in every instruction', () => {
    for (const id of IDS) {
      const text = flat(instruction(id))
      for (const phrase of [
        'Only a reproduced blocking failure inside the supported envelope is P0; other demonstrated in-envelope defects are P1.',
        'A P0 must name a concrete reproduction inside the envelope',
        'P1 observations are scheduled work and do not block the unit on their own',
        'Return `PASS` when no in-envelope P0 remains; list remaining P1 observations as P1 findings in that `PASS` verdict.',
        'Unsupported or speculative concerns',
        'A theoretical interleaving without a concrete reproduction is P2 hardening: mention it in prose only, never as a P0/P1 finding, and require no additional round.',
        'Do not re-report an observation already recorded as accepted or deferred without fresh evidence of an in-envelope P0.',
      ]) {
        expect(text, `${id}: ${phrase}`).toContain(phrase)
      }
      expect(text, id).toMatch(/"verdict": "PASS", "findings": \[ \{ "severity": "P1"/u)
      expect(text, id).toMatch(/"verdict": "FINDINGS", "findings": \[ \{ "severity": "P0"/u)
    }
  })

  it('removes the focused zero-finding exception and obsolete round-count rules', () => {
    const all = IDS.map((id) => instruction(id))
      .join('\n')
      .toLowerCase()
    for (const stale of [
      'verdict` is `pass` only when `findings` is empty',
      'pass requires every prior id `closed` and zero findings',
      'zero findings, p1 observations included',
      'a focused pass must close every prior finding and contain zero findings',
      'on a focused round a `pass` requires every prior finding closed and an empty `findings` list',
      'third round',
      'third-round',
      'three rounds',
    ]) {
      expect(all, stale).not.toContain(stale)
    }
  })

  it('documents the ordered repair options and bounded two-round working budget', () => {
    const order = [
      'Remove the unnecessary path.',
      'Eliminate the state that permits the failure.',
      'Simplify or tighten the contract.',
      'Reuse or consolidate an existing mechanism.',
      'Repair the shared root cause.',
      'Add a local guard only when the earlier options cannot satisfy the approved contract.',
    ]
    for (const id of IDS) {
      const text = flat(instruction(id))
      expect(text, id).toContain(
        'Budget one initial review plus at most one repair and re-review per unit.',
      )
      let previous = -1
      for (const step of order) {
        const index = text.indexOf(step)
        expect(index, `${id}: ${step}`).toBeGreaterThan(previous)
        previous = index
      }
      for (const phrase of [
        'Keep required validation, error handling, and safety checks.',
        'Add a regression at the affected boundary for a reproduced defect.',
        'A repair must not introduce new supported scenarios, requirements, or mechanisms outside the approved plan; record a proposed scope change separately and keep the repair within the approved contract.',
        'After `FINDINGS`, repair only reproduced P0 blockers and blocking conformance gaps; retain only non-blocking P1 observations for deferral in existing local review records and make no P1-only fixes in the repair round unless the approved repair already resolves them.',
        'send the work back to design or park the change instead of continuing local patch rounds',
        'when the same failure class repeats, reassess the design before another edit',
        'The budget never grants approval and does not cap engine review eligibility: only a current `PASS` ends the review obligation.',
        'Defer P1 observations by retaining them in the valid verdict and the existing local review record under `.dsh/workflows/records/`, and leave the reviewed inputs unchanged.',
        "Do not create or edit the active change's `issues.md` to defer observations after review; that changes reviewed inputs and invalidates evidence.",
        'Collect unresolved observations in lane handoffs before a local record is superseded or its worktree is retired.',
        "After the standard archive and any managed merge relying on the current integration evidence complete, record remaining observations in the archived change's `issues.md` as a separate documentation follow-up, preserving existing entries and avoiding duplicates; postpone that follow-up if the change is parked or the transition is incomplete.",
      ]) {
        expect(text, `${id}: ${phrase}`).toContain(phrase)
      }
    }
  })

  it('aligns focused task and integration confirmation and severity rules', () => {
    for (const id of ['review-task', 'review-integration']) {
      const text = flat(instruction(id))
      for (const phrase of [
        '## Focused re-review',
        'exactly one `closed` or `open` entry per prior id listed by the prompt (`[]` when it lists none)',
        'Include the complete `previous` list in both `PASS` and `FINDINGS`.',
        'A `closed` prior id must not be named by any finding; an `open` prior id must be repeated by exactly one finding whose `previousId` names it.',
        'Missing, duplicate, unknown, closed-id, or wrongly linked references are invalid output and reject the whole verdict with no `PASS`.',
        'Preserve the recorded severity of every prior finding on both `PASS` and `FINDINGS`.',
        "The linked finding's `severity` must match the recorded severity.",
        'Any explicit `severity` on an open confirmation must also match the recorded severity; on `PASS`, every open confirmation must explicitly include `"severity": "P1"`, since every prior P0 must be closed.',
        'Never downgrade a still-open prior finding, including through an intermediate `FINDINGS`: a prior P0 remains `P0` in every round until it is closed.',
        '`PASS` requires every prior P0 closed, every open confirmation explicitly `P1`, and only P1 findings.',
        'Open prior P1 observations and new P1 observations are permitted and recorded, each as a P1 finding.',
        'Any open prior P0 or new P0 requires `FINDINGS`, which lists every blocking P0 and any non-blocking P1 observations.',
        'Every prior P0 must be closed for `PASS`; each open prior id is repeated by exactly one finding whose `previousId` matches it and whose `severity` equals the recorded severity.',
        'On `PASS`, every open confirmation must explicitly carry `"severity": "P1"` and only P1 findings are allowed:',
        "An open confirmation's explicit severity is optional on `FINDINGS`, but if present it must match the recorded severity, and the linked finding's severity must always match it:",
        'Missing, duplicate, unknown, closed-id, or contradictory confirmations, a linked finding whose severity or `previousId` does not match, or an open confirmation that omits `severity` on `PASS` are invalid output and reject the whole verdict; no `PASS` is written.',
      ]) {
        expect(text, `${id}: ${phrase}`).toContain(phrase)
      }
      expect(text, id).toMatch(
        /"verdict": "PASS", "previous": \[ \{ "id": "f1", "status": "closed" \}, \{ "id": "f2", "status": "open", "severity": "P1" \} \], "findings": \[ \{ "severity": "P1"/u,
      )
      expect(text, id).toMatch(
        /"verdict": "FINDINGS", "previous": \[ \{ "id": "f1", "status": "open", "severity": "P0" \}, \{ "id": "f2", "status": "closed" \} \], "findings": \[ \{ "severity": "P0"/u,
      )
    }
    const task = flat(instruction('review-task'))
    expect(task).toContain(
      'focused re-review of a unit that already has a prior authoritative `PASS` or `FINDINGS` record',
    )
    expect(instruction('review-spec')).toContain('this instruction has no focused mode')
  })

  it('requires the final conformance task as a P0 plan-shape finding in the spec review', () => {
    const spec = flat(instruction('review-spec'))
    expect(spec).toContain('final serial task')
    expect(spec).toContain(
      'proposal goals, design decisions, and every delta-spec requirement and scenario',
    )
    expect(spec).toContain('concrete code and test/check evidence')
    expect(spec).toContain('P0 `plan-shape` finding')
    expect(spec).toContain('omitted element')
    expect(spec).toContain('`spec-conformance`')
  })

  it('requires the integration conformance ledger and focused full-ledger coverage', () => {
    const integration = flat(instruction('review-integration'))
    expect(integration).toContain('expected conformance IDs')
    expect(integration).toContain('one row per requirement and per scenario')
    expect(integration).toContain('`met` or `gap` and non-empty evidence')
    expect(integration).toContain('`spec-conformance`')
    expect(integration).toContain('complete current `conformance` ledger')
    expect(integration).toContain('blocking conformance gap')
    expect(integration).toContain('even when its general severity is P1')
    for (const id of ['review-task', 'review-spec', 'review-integration']) {
      expect(flat(instruction(id)), id).toContain('`spec-conformance`')
    }
  })
})
