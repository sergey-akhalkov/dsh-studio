import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
  collectPlanInputs,
  evaluateCanonicalAdmission,
  hashPlanInputs,
  parseSpecReviewRecord,
  planInputDigestAtCommit,
  readCanonicalAdmission,
  resolveEffectiveReviewState,
  SessionOverlayTable,
  selectCallableReviewer,
  transitionOverlay,
} from '../src/host/review-admission.ts'

const temporary: string[] = []
const tracked = ['design/approved/index.html']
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
  it('reads tracked approved files when the change directory exceeds the legacy Windows path limit', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-openspec-longpath-'))
    temporary.push(root)
    const changeDir = join(root, 'openspec', 'changes', 'n'.repeat(190))
    mkdirSync(join(changeDir, 'specs', 'cap'), { recursive: true })
    mkdirSync(join(changeDir, 'design', 'approved'), { recursive: true })
    writeFileSync(join(changeDir, 'proposal.md'), '# Proposal\n')
    writeFileSync(join(changeDir, 'design.md'), '# Design\n')
    writeFileSync(join(changeDir, 'tasks.md'), '- [ ] 1.1 Do work\n')
    writeFileSync(join(changeDir, 'specs', 'cap', 'spec.md'), '# Delta\n')
    writeFileSync(join(changeDir, 'design', 'approved', 'approval.md'), 'approved\n')
    const git = (...args: string[]): string =>
      execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim()
    git('init')
    git('config', 'user.email', 'review-test@example.com')
    git('config', 'user.name', 'Review Test')
    git('config', 'core.longpaths', 'true')
    git('add', '-A')
    git('commit', '-m', 'plan')
    const collection = await collectPlanInputs(changeDir)
    expect(collection.complete).toBe(true)
    expect(collection.files.has('design/approved/approval.md')).toBe(true)
  })

  it('accepts only commit objects when reading the plan at a recorded commit', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-openspec-plan-merge-'))
    temporary.push(root)
    const changeDir = join(root, 'openspec', 'changes', 'add-auth')
    mkdirSync(join(changeDir, 'specs', 'cap'), { recursive: true })
    writeFileSync(join(changeDir, 'proposal.md'), '# Proposal\n')
    writeFileSync(join(changeDir, 'design.md'), '# Design\n')
    writeFileSync(join(changeDir, 'tasks.md'), '- [ ] 1.1 Do work\n')
    writeFileSync(join(changeDir, 'specs', 'cap', 'spec.md'), '# Delta\n')
    const git = (...args: string[]): string =>
      execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim()
    git('init')
    git('config', 'user.email', 'review-test@example.com')
    git('config', 'user.name', 'Review Test')
    git('add', '-A')
    git('commit', '-m', 'plan')
    const commit = git('rev-parse', 'HEAD')
    const tree = git('rev-parse', 'HEAD^{tree}')
    expect(await planInputDigestAtCommit(root, 'add-auth', commit)).toMatch(/^[0-9a-f]{64}$/u)
    expect(await planInputDigestAtCommit(root, 'add-auth', tree)).toBeNull()
  })

  it('allows only plan inputs, normalizes checkboxes and preserves all other bytes', () => {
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

    const lineEndings = new Map(base)
    lineEndings.set('tasks.md', '- [ ] 1.1 Do work\r\n')
    expect(hashPlanInputs(lineEndings)).not.toBe(digest)

    const invalidLow = new Map<string, Uint8Array | string>(base)
    invalidLow.set('tasks.md', new Uint8Array([...Buffer.from('- [ ] 1.1 X\n'), 0x80, 0x0a]))
    const invalidHigh = new Map(invalidLow)
    invalidHigh.set('tasks.md', new Uint8Array([...Buffer.from('- [ ] 1.1 X\n'), 0x81, 0x0a]))
    expect(hashPlanInputs(invalidLow)).not.toBe(hashPlanInputs(invalidHigh))
  })

  it('reports incomplete plans, supports skip_specs and ignores untracked approved files', async () => {
    const root = tempChange()
    const complete = await collectPlanInputs(root, { trackedApproved: tracked })
    expect(complete.complete).toBe(true)
    expect([...complete.files.keys()]).toEqual([
      'design.md',
      'design/approved/index.html',
      'proposal.md',
      'specs/cap/spec.md',
      'tasks.md',
    ])

    rmSync(join(root, 'tasks.md'))
    const missing = await collectPlanInputs(root, { trackedApproved: tracked })
    expect(missing.complete).toBe(false)
    expect(missing.missing).toContain('tasks.md')

    const noSpecs = tempChange()
    rmSync(join(noSpecs, 'specs'), { recursive: true, force: true })
    writeFileSync(join(noSpecs, '.openspec.yaml'), 'skip_specs: true\n')
    const skipped = await collectPlanInputs(noSpecs, { trackedApproved: tracked })
    expect(skipped.complete).toBe(true)

    const untracked = tempChange()
    const clean = await collectPlanInputs(untracked, { trackedApproved: tracked })
    writeFileSync(join(untracked, 'design', 'approved', 'scratch.html'), 'untracked\n')
    const withScratch = await collectPlanInputs(untracked, { trackedApproved: tracked })
    expect([...withScratch.files.keys()]).toEqual([...clean.files.keys()])

    const gitError = await collectPlanInputs(untracked)
    expect(gitError.complete).toBe(false)
    expect(gitError.missing).toContain('design/approved tracked-file list unavailable')
  })

  it('accepts the repository change record in the portable single-commit format', async () => {
    const root = fileURLToPath(new URL('../../../../', import.meta.url))
    const recordPath = join(
      root,
      'openspec',
      'changes',
      'enforce-spec-review-admission',
      'reviews',
      'spec-review.md',
    )
    if (!existsSync(recordPath)) return
    const parsed = parseSpecReviewRecord(readFileSync(recordPath, 'utf8'))
    expect(parsed).toMatchObject({ ok: true, verdict: 'PASS' })
    if (!parsed.ok) return
    expect(parsed.reviewedCommit).toBe('5ca028c6c6ebd08adb783af8853f7b1afcd331e0')
    await expect(
      readCanonicalAdmission(root, 'enforce-spec-review-admission'),
    ).resolves.toMatchObject({ state: 'pass' })
  })
})

describe('review record parsing and canonical admission', () => {
  const pass =
    '- **Reviewer**: Codex\n- **Session**: spec-reviewer-1\n- **Reviewed commit**: abcdef1234567\n- **Verdict**: PASS\n'
  const findings = pass.replace('**Verdict**: PASS', '**Verdict**: FINDINGS')

  it('parses records and requires reviewer, session, commit and verdict', () => {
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
    expect(
      parseSpecReviewRecord(
        '- **Reviewer**: Codex\n- **Reviewed commit**: abcdef1234567\n- **Verdict**: PASS\n',
      ),
    ).toMatchObject({ ok: false, reason: 'review record has no reviewer session' })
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
    expect(evaluateCanonicalAdmission({ ...base, record: findingsRecord }).reviewer).toBe('Codex')
    expect(evaluateCanonicalAdmission({ ...base, reviewedDigest: 'b'.repeat(64) }).state).toBe(
      'stale',
    )
    expect(evaluateCanonicalAdmission({ ...base, reviewedCommitResolved: false }).state).toBe(
      'pending',
    )
    expect(evaluateCanonicalAdmission({ ...base, recordCommitted: false }).state).toBe('pending')
    expect(evaluateCanonicalAdmission(base).state).toBe('pass')
    expect(evaluateCanonicalAdmission({ ...base, record: invalidRecord }).state).toBe('pending')

    const fallback = parseSpecReviewRecord(pass.replace('Codex', 'Claude'))
    if (!fallback.ok) throw new Error('fallback fixture must parse')
    expect(
      evaluateCanonicalAdmission({ ...base, record: fallback, reviewedDigest: currentDigest }),
    ).toMatchObject({ state: 'pass', reviewer: 'Claude' })

    const original = new Map([
      ['proposal.md', 'p'],
      ['design.md', 'd'],
      ['tasks.md', '- [ ] 1.1 Original\n'],
    ])
    const edited = new Map(original)
    edited.set('tasks.md', '- [ ] 1.1 Changed text\n')
    expect(
      evaluateCanonicalAdmission({
        ...base,
        currentDigest: hashPlanInputs(edited),
        reviewedDigest: hashPlanInputs(original),
      }).state,
    ).toBe('stale')
  })

  it('uses session-effective reviewer availability and isolates overlays', () => {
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
    expect(transitionOverlay('draft', 'start-review')).toBe('draft')
    expect(transitionOverlay('cancelled', 'start-review')).toBe('cancelled')

    const overlays = new SessionOverlayTable()
    overlays.transition('session-a', 'change-a', 'start-review')
    overlays.transition('session-a', 'change-a', 'review-unavailable')
    overlays.transition('session-b', 'change-a', 'start-review')
    expect(overlays.get('session-a', 'change-a')).toBe('unavailable')
    expect(overlays.get('session-b', 'change-a')).toBe('reviewing')
    overlays.transition('session-a', 'change-a', 'discuss-draft')
    expect(overlays.get('session-a', 'change-a')).toBe('draft')
    expect(overlays.get('session-b', 'change-a')).toBe('reviewing')
    overlays.clearChange('change-a')
    expect(overlays.get('session-a', 'change-a')).toBeUndefined()
  })
})
