import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  collectPlanInputs,
  evaluateCanonicalAdmission,
  hashPlanInputs,
  parseSpecReviewRecord,
  resolveEffectiveReviewState,
  selectCallableReviewer,
  transitionOverlay,
} from '../src/host/review-admission.ts'

const temporary: string[] = []
function tempChange(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-openspec-admission-'))
  temporary.push(root)
  mkdirSync(join(root, 'specs', 'cap'), { recursive: true })
  mkdirSync(join(root, 'design', 'approved'), { recursive: true })
  mkdirSync(join(root, 'reviews'), { recursive: true })
  writeFileSync(join(root, 'proposal.md'), '# Proposal\n')
  writeFileSync(join(root, 'design.md'), '# Design\n')
  writeFileSync(join(root, 'tasks.md'), '- [ ] 1.1 Do work\n')
  writeFileSync(join(root, 'specs', 'cap', 'spec.md'), '# Delta\n')
  writeFileSync(join(root, 'design', 'approved', 'index.html'), '<html></html>\n')
  writeFileSync(join(root, 'reviews', 'spec-review.md'), 'review\n')
  return root
}

afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('plan input digest', () => {
  it('allows only plan inputs and normalizes task checkboxes', () => {
    const base = new Map<string, string>([
      ['proposal.md', 'p'],
      ['design.md', 'd'],
      ['tasks.md', '- [ ] 1.1 Do work\n'],
      ['specs/cap/spec.md', 's'],
      ['design/approved/index.html', 'a'],
      ['reviews/spec-review.md', 'r'],
      ['delivery.md', 'e'],
    ])
    const digest = hashPlanInputs(base)
    expect(digest).toMatch(/^[0-9a-f]{64}$/)

    const checked = new Map(base)
    checked.set('tasks.md', '- [x] 1.1 Do work\n')
    expect(hashPlanInputs(checked)).toBe(digest)

    const reviewChanged = new Map(base)
    reviewChanged.set('reviews/spec-review.md', 'changed\n')
    reviewChanged.set('delivery.md', 'changed\n')
    expect(hashPlanInputs(reviewChanged)).toBe(digest)

    const textChanged = new Map(base)
    textChanged.set('tasks.md', '- [ ] 1.1 Do other work\n')
    expect(hashPlanInputs(textChanged)).not.toBe(digest)

    const approvedChanged = new Map(base)
    approvedChanged.set('design/approved/index.html', '<html>changed</html>\n')
    expect(hashPlanInputs(approvedChanged)).not.toBe(digest)
  })

  it('reports incomplete plans and supports skip_specs', async () => {
    const root = tempChange()
    const complete = await collectPlanInputs(root)
    expect(complete.complete).toBe(true)
    expect([...complete.files.keys()]).toEqual([
      'design.md',
      'design/approved/index.html',
      'proposal.md',
      'specs/cap/spec.md',
      'tasks.md',
    ])

    rmSync(join(root, 'tasks.md'))
    const missing = await collectPlanInputs(root)
    expect(missing.complete).toBe(false)
    expect(missing.missing).toContain('tasks.md')

    const noSpecs = tempChange()
    rmSync(join(noSpecs, 'specs'), { recursive: true, force: true })
    writeFileSync(join(noSpecs, '.openspec.yaml'), 'skip_specs: true\n')
    const skipped = await collectPlanInputs(noSpecs)
    expect(skipped.complete).toBe(true)
  })
})

describe('review record parsing and canonical admission', () => {
  const pass =
    '- **Reviewer**: Codex\n- **Session**: spec-reviewer-1\n- **Reviewed commit**: abcdef1234567\n- **Verdict**: PASS\n'
  const findings = pass.replace('**Verdict**: PASS', '**Verdict**: FINDINGS')

  it('parses current and non-pass records and rejects malformed records', () => {
    expect(parseSpecReviewRecord(pass)).toMatchObject({
      ok: true,
      verdict: 'PASS',
      reviewer: 'Codex',
      session: 'spec-reviewer-1',
      reviewedCommit: 'abcdef1234567',
    })
    expect(parseSpecReviewRecord(findings)).toMatchObject({ ok: true, verdict: 'FINDINGS' })
    expect(parseSpecReviewRecord('- **Verdict**: PASS\n')).toMatchObject({ ok: false })
    expect(parseSpecReviewRecord('- **Reviewer**: Codex\n- **Verdict**: MAYBE\n')).toMatchObject({
      ok: false,
    })
  })

  it('evaluates canonical states without consulting session availability', () => {
    const record = parseSpecReviewRecord(pass)
    const findingsRecord = parseSpecReviewRecord(findings)
    const invalidRecord = parseSpecReviewRecord('bad')
    if (!record.ok) throw new Error('fixture must parse')
    const currentDigest = 'a'.repeat(64)
    const base = {
      complete: true,
      currentDigest,
      record,
      recordCommitted: true,
      reviewedDigest: currentDigest,
      reviewedCommitResolved: true,
    }
    expect(evaluateCanonicalAdmission({ ...base, complete: false }).state).toBe('incomplete')
    expect(evaluateCanonicalAdmission({ ...base, record: null }).state).toBe('pending')
    expect(evaluateCanonicalAdmission({ ...base, record: findingsRecord }).state).toBe('findings')
    expect(evaluateCanonicalAdmission({ ...base, reviewedDigest: 'b'.repeat(64) }).state).toBe(
      'stale',
    )
    expect(evaluateCanonicalAdmission({ ...base, recordCommitted: false }).state).toBe('pending')
    expect(evaluateCanonicalAdmission(base).state).toBe('pass')
    expect(evaluateCanonicalAdmission({ ...base, record: invalidRecord }).state).toBe('pending')
  })

  it('uses session-effective reviewer availability and keeps overlays isolated', () => {
    expect(selectCallableReviewer('codex', (tool) => tool === 'subagent_claude_code')).toEqual({
      reviewer: 'claude',
      tool: 'subagent_claude_code',
      fallback: true,
    })
    expect(selectCallableReviewer('codex', () => false)).toBeNull()

    expect(resolveEffectiveReviewState('pass', 'cancelled')).toBe('pass')
    expect(resolveEffectiveReviewState('pending', undefined)).toBe('pending')
    expect(resolveEffectiveReviewState('pending', 'reviewing')).toBe('reviewing')
    expect(resolveEffectiveReviewState('pending', 'unavailable')).toBe('unavailable')
    expect(resolveEffectiveReviewState('pending', 'draft')).toBe('draft')
    expect(resolveEffectiveReviewState('pending', 'cancelled')).toBe('cancelled')
    expect(resolveEffectiveReviewState('findings', 'draft')).toBe('draft')

    expect(transitionOverlay(undefined, 'start-review')).toBe('reviewing')
    expect(transitionOverlay('reviewing', 'review-unavailable')).toBe('unavailable')
    expect(transitionOverlay('unavailable', 'discuss-draft')).toBe('draft')
    expect(transitionOverlay('draft', 'discuss-draft')).toBe('draft')
    expect(transitionOverlay('reviewing', 'cancel-review')).toBe('cancelled')
    expect(transitionOverlay('draft', 'retry-review')).toBe('reviewing')
    expect(transitionOverlay('cancelled', 'retry-review')).toBe('reviewing')
  })
})
