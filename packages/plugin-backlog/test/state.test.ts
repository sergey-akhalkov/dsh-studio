import { mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CommandRunner } from '../src/host/command.ts'
import { defaultCommandRunner } from '../src/host/command.ts'
import {
  acquireCheckoutLock,
  acquireIssueDispatch,
  acquireLease,
  appendJournalEntry,
  checkoutLockFile,
  clearClaimRecord,
  compareAndSwapJsonFile,
  consumeReviewEvidence,
  dispatchFile,
  emptyPublication,
  ensureStateDirectory,
  issueBindingFile,
  type JournalInput,
  journalFile,
  leaseFile,
  readApproval,
  readBatch,
  readCheckoutLock,
  readClaimRecord,
  readIdentity,
  readIssueBinding,
  readIssueDispatch,
  readJournal,
  readLease,
  readPresentation,
  readPublication,
  readRunReport,
  reconcileExpiration,
  recordIssueSession,
  releaseCheckoutLock,
  releaseIssueDispatch,
  releaseLease,
  renewCheckoutLock,
  reserveIssueBinding,
  stateDirectory,
  verifyCheckoutLock,
  withCheckoutLock,
  writeApproval,
  writeBatch,
  writeClaimRecord,
  writeIdentity,
  writeJsonFile,
  writePresentation,
  writePublication,
  writeRunReport,
} from '../src/host/state.ts'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'backlog-state-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true })
  })
  return root
}

function fakeGit(branch = 'automation/change/A', revision = 'revision-1') {
  const calls: string[][] = []
  const runner: CommandRunner = {
    run(command, args) {
      calls.push([command, ...args])
      const head = args[0] === 'rev-parse' && args[1] === 'HEAD' ? revision : branch
      return Promise.resolve({ exitCode: 0, stdout: `${head}\n`, stderr: '' })
    },
  }
  return { calls, runner }
}

/** Install a guard left by a dead process, old enough to be recovered. */
async function staleGuard(path: string): Promise<void> {
  await writeFile(path, 'dead-owner', 'utf8')
  const old = new Date(Date.now() - 6_000)
  await utimes(path, old, old)
}

describe('backlog state', () => {
  it('creates a self-ignored state directory and round-trips every record', async () => {
    const root = await tempRoot()
    const init = await defaultCommandRunner.run('git', ['init', '--quiet'], { cwd: root })
    expect(init.exitCode).toBe(0)
    const directory = await ensureStateDirectory(root)
    expect(directory).toBe(stateDirectory(root))
    expect(await readFile(join(root, '.dsh', '.gitignore'), 'utf8')).toBe('*\n')

    await writePresentation(root, 7, {
      headSha: 'head-1',
      presentedAt: '2026-12-12T12:00:00Z',
      commentId: 11,
    })
    expect(await readPresentation(root, 7)).toEqual({
      headSha: 'head-1',
      presentedAt: '2026-12-12T12:00:00Z',
      commentId: 11,
    })

    await writeApproval(root, 7, {
      reviewId: 12,
      commitSha: 'head-1',
      approvedAt: '2026-12-12T12:05:00Z',
    })
    expect(await readApproval(root, 7)).toMatchObject({ reviewId: 12, commitSha: 'head-1' })

    await writeIdentity(root, {
      appLogin: 'dsh-agent[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    expect(await readIdentity(root)).toMatchObject({ ownerLogin: 'owner' })

    await writeBatch(root, {
      id: 'batch-1',
      runId: 'run-1',
      changes: ['one'],
      lanes: ['one#1'],
      startedAt: '2026-12-12T12:00:00Z',
      updatedAt: '2026-12-12T12:00:00Z',
    })
    expect(await readBatch(root, 'batch-1')).toMatchObject({ changes: ['one'] })

    const claim = {
      change: 'one',
      ref: 'refs/heads/automation/claim/one',
      sha: 'a'.repeat(40),
      runId: 'run-1',
      attempt: 'attempt-1',
      acquiredAt: 1,
      expiresAt: 2,
    }
    await writeClaimRecord(root, claim)
    expect(await readClaimRecord(root, 'one')).toEqual(claim)
    expect(await clearClaimRecord(root, 'one', 'run-1', 'attempt-2')).toBe(false)
    expect(await clearClaimRecord(root, 'one', 'run-1', 'attempt-1')).toBe(true)
    expect(await readClaimRecord(root, 'one')).toBeUndefined()

    await writePublication(root, 'exploratory', {
      findings: {
        fingerprint: { issue: 5, lastOccurrence: 'window-1', updatedAt: '2026-12-12T12:00:00Z' },
      },
      runs: { 'run-1': 1 },
    })
    expect(await readPublication(root, 'exploratory')).toMatchObject({
      runs: { 'run-1': 1 },
    })
    expect(emptyPublication()).toEqual({ findings: {}, runs: {} })

    await writeRunReport(root, {
      runId: 'run-1',
      job: 'exploratory',
      startedAt: '2026-12-12T12:00:00Z',
      outcome: 'reported',
    })
    expect(await readRunReport(root, 'run-1')).toMatchObject({ outcome: 'reported' })

    await expect(
      writeJsonFile(join(directory, 'broken.json'), { ok: true }).then(() =>
        readFile(join(directory, 'broken.json'), 'utf8'),
      ),
    ).resolves.toContain('"ok": true')
    const status = await defaultCommandRunner.run('git', ['status', '--porcelain'], { cwd: root })
    expect(status.exitCode).toBe(0)
    expect(status.stdout.trim()).toBe('')
  })

  it('takes one lease, refuses a live second run, and recovers an expired one', async () => {
    const root = await tempRoot()
    const first = await acquireLease({
      root,
      job: 'proposal',
      runId: 'run-1',
      ttlMs: 60_000,
      now: () => 1_000,
    })
    expect(first.acquired).toBe(true)
    const refused = await acquireLease({
      root,
      job: 'proposal',
      runId: 'run-2',
      ttlMs: 60_000,
      now: () => 1_000,
    })
    expect(refused.acquired).toBe(false)
    expect(refused.lease.runId).toBe('run-1')
    expect(await readLease(root, 'proposal', () => 1_000)).toMatchObject({ active: true })

    expect(await releaseLease(root, 'proposal', 'run-2', first.lease.attempt)).toBe(false)
    // A different attempt of the same run never releases the live record.
    expect(await releaseLease(root, 'proposal', 'run-1', 'another-attempt')).toBe(false)
    expect(await releaseLease(root, 'proposal', 'run-1', first.lease.attempt, () => 1_500)).toBe(
      true,
    )

    await acquireLease({ root, job: 'proposal', runId: 'run-1', ttlMs: 1_000, now: () => 2_000 })
    expect(
      await reconcileExpiration(root, { clock: () => 4_000, confirm: async () => true }),
    ).toMatchObject({ leases: [{ runId: 'run-1' }] })
    const recovered = await acquireLease({
      root,
      job: 'proposal',
      runId: 'run-2',
      ttlMs: 60_000,
      now: () => 4_000,
    })
    expect(recovered.acquired).toBe(true)
    expect(recovered.lease.runId).toBe('run-2')
    // A stale record without a live owner never refuses the next scheduler.
    expect(await readLease(root, 'proposal', () => 4_000)).toMatchObject({ active: true })
  })

  it('recovers one expired lease for exactly one of two concurrent runs', async () => {
    const root = await tempRoot()
    await acquireLease({ root, job: 'proposal', runId: 'run-0', ttlMs: 600, now: () => 0 })
    // Without a reconciliation the expired lease authorizes no new attempt.
    const blocked = await Promise.all([
      acquireLease({ root, job: 'proposal', runId: 'run-1', ttlMs: 60_000, now: () => 1_000 }),
      acquireLease({ root, job: 'proposal', runId: 'run-2', ttlMs: 60_000, now: () => 1_000 }),
    ])
    expect(blocked.every((attempt) => !attempt.acquired && attempt.expired === true)).toBe(true)
    await reconcileExpiration(root, { clock: () => 1_000, confirm: async () => true })
    const [first, second] = await Promise.all([
      acquireLease({ root, job: 'proposal', runId: 'run-1', ttlMs: 60_000, now: () => 1_000 }),
      acquireLease({ root, job: 'proposal', runId: 'run-2', ttlMs: 60_000, now: () => 1_000 }),
    ])
    expect([first.acquired, second.acquired].filter(Boolean)).toHaveLength(1)
    const winner = first.acquired ? 'run-1' : 'run-2'
    // The winner's record is the surviving one; recovery never overwrites it.
    expect((await readLease(root, 'proposal', () => 1_000))?.lease.runId).toBe(winner)
  })

  it('recovers an expired lease under a stale guard for exactly one run', async () => {
    const root = await tempRoot()
    await acquireLease({ root, job: 'proposal', runId: 'run-0', ttlMs: 600, now: () => 0 })
    // A dead process left its guard behind; both contenders see the same stale
    // instance and must not delete the guard the other one installs.
    await staleGuard(`${leaseFile(root, 'proposal')}.guard`)
    await reconcileExpiration(root, { clock: () => 1_000, confirm: async () => true })
    const [first, second] = await Promise.all([
      acquireLease({ root, job: 'proposal', runId: 'run-1', ttlMs: 60_000, now: () => 1_000 }),
      acquireLease({ root, job: 'proposal', runId: 'run-2', ttlMs: 60_000, now: () => 1_000 }),
    ])
    expect([first.acquired, second.acquired].filter(Boolean)).toHaveLength(1)
    const winner = first.acquired ? 'run-1' : 'run-2'
    const winnerLease = first.acquired ? first.lease : second.lease
    const stored = await readLease(root, 'proposal', () => 1_000)
    expect(stored?.lease).toEqual(winnerLease)
    // The loser's release is false: only the recorded owner can release.
    expect(
      await releaseLease(
        root,
        'proposal',
        winner === 'run-1' ? 'run-2' : 'run-1',
        winnerLease.attempt,
      ),
    ).toBe(false)
    expect(await releaseLease(root, 'proposal', winner, winnerLease.attempt, () => 1_000)).toBe(
      true,
    )
  })
})

describe('checkout lock', () => {
  it('serializes the proposal and the implementation, then checks the branch', async () => {
    const root = await tempRoot()
    const git = fakeGit('automation/change/A')
    const held = await acquireCheckoutLock({
      root,
      job: 'proposal',
      runId: 'run-1',
      git: git.runner,
      ttlMs: 60_000,
      waitMs: 60_000,
    })
    expect(held).toMatchObject({ acquired: true, branch: 'automation/change/A' })
    expect(await readFile(checkoutLockFile(root), 'utf8')).toContain('"runId": "run-1"')
    if (!held.acquired) throw new Error('the proposal lock was not acquired')

    const busy = await acquireCheckoutLock({
      root,
      job: 'implementation',
      runId: 'run-2',
      git: git.runner,
      ttlMs: 60_000,
      waitMs: 0,
    })
    expect(busy).toMatchObject({ acquired: false, reason: 'busy', holder: { runId: 'run-1' } })

    expect(await releaseCheckoutLock(root, 'run-1', 'proposal', 'another-attempt')).toBe(false)
    expect(await releaseCheckoutLock(root, 'run-1', 'proposal', held.lock.attempt)).toBe(true)
    const acquired = await acquireCheckoutLock({
      root,
      job: 'implementation',
      runId: 'run-2',
      git: git.runner,
      ttlMs: 60_000,
      waitMs: 0,
      expectedBranch: 'automation/change/A',
    })
    expect(acquired).toMatchObject({ acquired: true, branch: 'automation/change/A' })
    // Acquisition never switches HEAD or writes the index.
    expect(git.calls.every((call) => call.join(' ') === 'git rev-parse --abbrev-ref HEAD')).toBe(
      true,
    )
  })

  it('waits while the proposal holds the lock and finds the expected branch after it', async () => {
    const root = await tempRoot()
    const git = fakeGit('automation/change/A')
    let now = 1_000
    const steps: number[] = []
    let released = false
    const proposal = await acquireCheckoutLock({
      root,
      job: 'proposal',
      runId: 'run-1',
      git: git.runner,
      ttlMs: 60_000,
      waitMs: 0,
      now: () => now,
    })
    if (!proposal.acquired) throw new Error('the proposal lock was not acquired')
    const result = await acquireCheckoutLock({
      root,
      job: 'implementation',
      runId: 'run-2',
      git: git.runner,
      ttlMs: 60_000,
      waitMs: 10_000,
      pollMs: 1_000,
      expectedBranch: 'automation/change/A',
      now: () => now,
      sleep: async (ms) => {
        steps.push(ms)
        now += ms
        if (!released) {
          released = true
          await releaseCheckoutLock(root, 'run-1', 'proposal', proposal.lock.attempt)
        }
      },
    })
    expect(steps).toEqual([1_000])
    expect(result).toMatchObject({ acquired: true, branch: 'automation/change/A' })
    expect(git.calls).toHaveLength(2)
  })

  it('releases on a branch mismatch and recovers an expired lock', async () => {
    const root = await tempRoot()
    const git = fakeGit('automation/impl/B')
    const mismatch = await acquireCheckoutLock({
      root,
      job: 'monitor',
      runId: 'run-1',
      git: git.runner,
      ttlMs: 60_000,
      waitMs: 0,
      expectedBranch: 'automation/change/A',
    })
    expect(mismatch).toMatchObject({
      acquired: false,
      reason: 'branch',
      expected: 'automation/change/A',
      branch: 'automation/impl/B',
    })
    // The mismatch released the lock.
    const retry = await acquireCheckoutLock({
      root,
      job: 'monitor',
      runId: 'run-2',
      git: git.runner,
      ttlMs: 1_000,
      waitMs: 0,
      now: () => 2_000,
    })
    expect(retry.acquired).toBe(true)
    const expired = await acquireCheckoutLock({
      root,
      job: 'implementation',
      runId: 'run-3',
      git: git.runner,
      ttlMs: 1_000,
      waitMs: 0,
      now: () => 4_000,
    })
    expect(expired.acquired).toBe(true)
  })

  it('runs an action under the lock and always releases it', async () => {
    const root = await tempRoot()
    const git = fakeGit()
    const outcome = await withCheckoutLock(
      {
        root,
        job: 'proposal',
        runId: 'run-1',
        git: git.runner,
        ttlMs: 60_000,
        waitMs: 0,
        expectedBranch: 'automation/change/A',
      },
      (branch) => Promise.resolve(`saw ${branch}`),
    )
    expect(outcome).toMatchObject({ acquired: true, value: 'saw automation/change/A' })
    expect(await readFile(checkoutLockFile(root), 'utf8').catch(() => 'absent')).toBe('absent')
  })

  it('recovers one expired lock for exactly one of three concurrent owners', async () => {
    const root = await tempRoot()
    const git = fakeGit()
    const stale = await acquireCheckoutLock({
      root,
      job: 'proposal',
      runId: 'run-0',
      git: git.runner,
      ttlMs: 600,
      waitMs: 0,
      now: () => 0,
    })
    expect(stale.acquired).toBe(true)
    const attempts = await Promise.all(
      ['run-1', 'run-2', 'run-3'].map((runId) =>
        acquireCheckoutLock({
          root,
          job: 'monitor',
          runId,
          git: git.runner,
          ttlMs: 60_000,
          waitMs: 0,
          now: () => 1_000,
        }),
      ),
    )
    const owners = attempts.flatMap((attempt) => (attempt.acquired ? [attempt.lock.runId] : []))
    expect(owners).toHaveLength(1)
    // The recovery re-reads the owner and never deletes a lock it did not take.
    expect(await readFile(checkoutLockFile(root), 'utf8')).toContain(`"runId": "${owners[0]}"`)
    const stored = await readCheckoutLock(root)
    expect(await releaseCheckoutLock(root, 'run-0', 'proposal', stored?.attempt ?? '')).toBe(false)
    expect(
      await releaseCheckoutLock(root, owners[0] as string, 'monitor', stored?.attempt ?? ''),
    ).toBe(true)
  })

  it('recovers a stale lock and guard for exactly one owner', async () => {
    const root = await tempRoot()
    const file = checkoutLockFile(root)
    await writeJsonFile(file, {
      job: 'proposal',
      runId: 'run-0',
      checkout: root,
      acquiredAt: 0,
      expiresAt: 600,
      pid: 1,
    })
    await staleGuard(`${file}.guard`)
    const git = fakeGit()
    const attempts = await Promise.all(
      ['run-1', 'run-2', 'run-3'].map((runId) =>
        acquireCheckoutLock({
          root,
          job: 'monitor',
          runId,
          git: git.runner,
          ttlMs: 60_000,
          waitMs: 0,
          now: () => 1_000,
        }),
      ),
    )
    const owners = attempts.flatMap((attempt) => (attempt.acquired ? [attempt.lock.runId] : []))
    expect(owners).toHaveLength(1)
    const winner = owners[0] ?? ''
    // The record on disk is the winner's, not a later recovery overwrite.
    expect(await readFile(file, 'utf8')).toContain(`"runId": "${winner}"`)
    const stored = await readCheckoutLock(root)
    expect(await releaseCheckoutLock(root, 'run-0', 'proposal', stored?.attempt ?? '')).toBe(false)
    expect(await releaseCheckoutLock(root, winner, 'monitor', stored?.attempt ?? '')).toBe(true)
  })

  it('extends a running action past the ttl and releases it after the action', async () => {
    const root = await tempRoot()
    const git = fakeGit()
    let releaseAction: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      releaseAction = resolve
    })
    const running = withCheckoutLock(
      {
        root,
        job: 'proposal',
        runId: 'run-1',
        git: git.runner,
        ttlMs: 600,
        waitMs: 0,
      },
      async () => {
        await gate
        return 'finished'
      },
    )
    try {
      // Several ttl periods pass while the action is still running.
      await new Promise((resolve) => setTimeout(resolve, 1_500))
      const contender = await acquireCheckoutLock({
        root,
        job: 'implementation',
        runId: 'run-2',
        git: git.runner,
        ttlMs: 60_000,
        waitMs: 0,
      })
      expect(contender).toMatchObject({
        acquired: false,
        reason: 'busy',
        holder: { runId: 'run-1' },
      })
    } finally {
      releaseAction?.()
    }
    expect(await running).toMatchObject({ acquired: true, value: 'finished' })
    expect(await readFile(checkoutLockFile(root), 'utf8').catch(() => 'absent')).toBe('absent')
    const after = await acquireCheckoutLock({
      root,
      job: 'implementation',
      runId: 'run-3',
      git: git.runner,
      ttlMs: 60_000,
      waitMs: 0,
    })
    expect(after.acquired).toBe(true)
  })

  it('verifies the expected revision and releases the lock on a mismatch', async () => {
    const root = await tempRoot()
    const git = fakeGit('automation/change/A', 'revision-2')
    const refused = await acquireCheckoutLock({
      root,
      job: 'monitor',
      runId: 'run-1',
      git: git.runner,
      ttlMs: 60_000,
      waitMs: 0,
      expectedBranch: 'automation/change/A',
      expectedRevision: 'revision-1',
    })
    expect(refused).toMatchObject({
      acquired: false,
      reason: 'revision',
      expected: 'revision-1',
      revision: 'revision-2',
    })
    // The mismatch released the lock instead of protecting a moved checkout.
    expect(await readFile(checkoutLockFile(root), 'utf8').catch(() => 'absent')).toBe('absent')
    const accepted = await acquireCheckoutLock({
      root,
      job: 'monitor',
      runId: 'run-2',
      git: git.runner,
      ttlMs: 60_000,
      waitMs: 0,
      expectedRevision: 'revision-2',
    })
    expect(accepted).toMatchObject({
      acquired: true,
      branch: 'automation/change/A',
      revision: 'revision-2',
    })
  })

  it('refuses a dependent operation after the lock was lost', async () => {
    const root = await tempRoot()
    const git = fakeGit('automation/change/A', 'revision-2')
    await acquireCheckoutLock({
      root,
      job: 'proposal',
      runId: 'run-1',
      git: git.runner,
      ttlMs: 1_000,
      waitMs: 0,
      now: () => 1_000,
    })
    const held = await verifyCheckoutLock({
      root,
      runId: 'run-1',
      git: git.runner,
      now: () => 1_500,
      expectedBranch: 'automation/change/A',
    })
    expect(held).toMatchObject({ owned: true, branch: 'automation/change/A' })
    const moved = await verifyCheckoutLock({
      root,
      runId: 'run-1',
      git: git.runner,
      now: () => 1_500,
      expectedRevision: 'revision-1',
    })
    expect(moved).toMatchObject({
      owned: false,
      reason: 'revision',
      expected: 'revision-1',
      actual: 'revision-2',
    })
    // The next run recovers our expired lock while the owner was away.
    const recovered = await acquireCheckoutLock({
      root,
      job: 'proposal',
      runId: 'run-2',
      git: git.runner,
      ttlMs: 60_000,
      waitMs: 0,
      now: () => 3_000,
    })
    expect(recovered.acquired).toBe(true)
    await expect(
      verifyCheckoutLock({ root, runId: 'run-1', git: git.runner, now: () => 3_000 }),
    ).resolves.toMatchObject({ owned: false, reason: 'foreign', holder: { runId: 'run-2' } })
    await expect(
      verifyCheckoutLock({ root, runId: 'run-2', git: git.runner, now: () => 3_000 }),
    ).resolves.toMatchObject({ owned: true })
    if (!recovered.acquired) throw new Error('the recovering lock was not acquired')
    await releaseCheckoutLock(root, 'run-2', 'proposal', recovered.lock.attempt)
    await expect(
      verifyCheckoutLock({ root, runId: 'run-1', git: git.runner, now: () => 3_000 }),
    ).resolves.toMatchObject({ owned: false, reason: 'missing' })
    // A lock of ours that expired but nobody recovered is reported as expired.
    const expiring = await acquireCheckoutLock({
      root,
      job: 'proposal',
      runId: 'run-3',
      git: git.runner,
      ttlMs: 1_000,
      waitMs: 0,
      now: () => 3_000,
    })
    if (!expiring.acquired) throw new Error('the expiring lock was not acquired')
    await expect(
      verifyCheckoutLock({ root, runId: 'run-3', git: git.runner, now: () => 5_000 }),
    ).resolves.toMatchObject({ owned: false, reason: 'expired', holder: { runId: 'run-3' } })
    await releaseCheckoutLock(root, 'run-3', 'proposal', expiring.lock.attempt)
  })

  it('keeps ownership on the (job, runId) pair and never removes another job’s lock', async () => {
    const root = await tempRoot()
    const git = fakeGit('automation/change/A')
    const proposal = await acquireCheckoutLock({
      root,
      job: 'proposal',
      runId: 'run-1',
      git: git.runner,
      ttlMs: 60_000,
      waitMs: 0,
      now: () => 1_000,
    })
    expect(proposal.acquired).toBe(true)
    // The same run id under another job is a different owner: it neither takes
    // the lock nor removes it with a mismatched branch.
    const foreign = await acquireCheckoutLock({
      root,
      job: 'implementation',
      runId: 'run-1',
      git: fakeGit('automation/impl/B').runner,
      ttlMs: 60_000,
      waitMs: 0,
      expectedBranch: 'automation/change/A',
      now: () => 1_000,
    })
    expect(foreign).toMatchObject({
      acquired: false,
      reason: 'busy',
      holder: { job: 'proposal', runId: 'run-1' },
    })
    if (!proposal.acquired) throw new Error('the proposal lock was not acquired')
    expect(
      await renewCheckoutLock(
        root,
        'run-1',
        'implementation',
        proposal.lock.attempt,
        60_000,
        () => 1_000,
      ),
    ).toBe(false)
    expect(
      await renewCheckoutLock(
        root,
        'run-1',
        'proposal',
        proposal.lock.attempt,
        60_000,
        () => 1_000,
      ),
    ).toBe(true)
    expect(await releaseCheckoutLock(root, 'run-1', 'implementation', proposal.lock.attempt)).toBe(
      false,
    )
    expect(await readCheckoutLock(root)).toMatchObject({ job: 'proposal', runId: 'run-1' })
    await expect(
      verifyCheckoutLock({
        root,
        runId: 'run-1',
        job: 'implementation',
        git: git.runner,
        now: () => 1_500,
      }),
    ).resolves.toMatchObject({ owned: false, reason: 'foreign', holder: { job: 'proposal' } })
    // The proposal keeps working: no third run takes the checkout it protects.
    const third = await acquireCheckoutLock({
      root,
      job: 'monitor',
      runId: 'run-2',
      git: git.runner,
      ttlMs: 60_000,
      waitMs: 0,
      now: () => 1_500,
    })
    expect(third).toMatchObject({ acquired: false, reason: 'busy', holder: { runId: 'run-1' } })
    expect(await releaseCheckoutLock(root, 'run-1', 'proposal', proposal.lock.attempt)).toBe(true)
    const after = await acquireCheckoutLock({
      root,
      job: 'monitor',
      runId: 'run-2',
      git: git.runner,
      ttlMs: 60_000,
      waitMs: 0,
      now: () => 1_500,
    })
    expect(after.acquired).toBe(true)
  })

  it('refuses ownership that another run took during the slow HEAD read', async () => {
    const root = await tempRoot()
    let clock = 1_000
    let recovered = false
    const recovery = fakeGit('automation/change/A').runner
    const slowGit: CommandRunner = {
      async run(_command, args) {
        clock += 600
        if (!(args[0] === 'rev-parse' && args[1] === '--abbrev-ref') && !recovered) {
          recovered = true
          // The second read ends at 2_200, past the ttl: another run recovered
          // the expired lock while this verification was still reading HEAD.
          await acquireCheckoutLock({
            root,
            job: 'implementation',
            runId: 'run-2',
            git: recovery,
            ttlMs: 60_000,
            waitMs: 0,
            now: () => clock,
          })
        }
        return {
          exitCode: 0,
          stdout:
            args[0] === 'rev-parse' && args[1] === '--abbrev-ref'
              ? 'automation/change/A\n'
              : 'revision-1\n',
          stderr: '',
        }
      },
    }
    await acquireCheckoutLock({
      root,
      job: 'proposal',
      runId: 'run-1',
      git: recovery,
      ttlMs: 1_000,
      waitMs: 0,
      now: () => 1_000,
    })
    await expect(
      verifyCheckoutLock({
        root,
        runId: 'run-1',
        job: 'proposal',
        git: slowGit,
        expectedBranch: 'automation/change/A',
        now: () => clock,
      }),
    ).resolves.toMatchObject({
      owned: false,
      reason: 'foreign',
      holder: { job: 'implementation', runId: 'run-2' },
    })
  })

  it('refuses ownership that expired during the slow HEAD read', async () => {
    const root = await tempRoot()
    const git = fakeGit('automation/change/A')
    let clock = 1_000
    await acquireCheckoutLock({
      root,
      job: 'proposal',
      runId: 'run-1',
      git: git.runner,
      ttlMs: 1_000,
      waitMs: 0,
      now: () => clock,
    })
    clock = 1_999
    const slowGit: CommandRunner = {
      run(_command, args) {
        clock += 100
        return Promise.resolve({
          exitCode: 0,
          stdout:
            args[0] === 'rev-parse' && args[1] === '--abbrev-ref'
              ? 'automation/change/A\n'
              : 'revision-1\n',
          stderr: '',
        })
      },
    }
    await expect(
      verifyCheckoutLock({
        root,
        runId: 'run-1',
        job: 'proposal',
        git: slowGit,
        expectedBranch: 'automation/change/A',
        now: () => clock,
      }),
    ).resolves.toMatchObject({ owned: false, reason: 'expired', holder: { runId: 'run-1' } })
  })

  it('refuses a lock that expired during the acquisition HEAD read', async () => {
    const root = await tempRoot()
    let clock = 1_000
    const slowGit: CommandRunner = {
      run(_command, args) {
        clock += 600
        return Promise.resolve({
          exitCode: 0,
          stdout:
            args[0] === 'rev-parse' && args[1] === '--abbrev-ref'
              ? 'automation/change/A\n'
              : 'revision-1\n',
          stderr: '',
        })
      },
    }
    const result = await acquireCheckoutLock({
      root,
      job: 'proposal',
      runId: 'run-1',
      git: slowGit,
      ttlMs: 1_000,
      waitMs: 0,
      expectedRevision: 'revision-1',
      now: () => clock,
    })
    expect(result).toMatchObject({
      acquired: false,
      reason: 'busy',
      holder: { job: 'proposal', runId: 'run-1' },
    })
    const stored = await readCheckoutLock(root)
    expect(await releaseCheckoutLock(root, 'run-1', 'proposal', stored?.attempt ?? '')).toBe(true)
  })
})

describe('issue dispatch', () => {
  it('refuses a second delivery under the same run id and keeps the recorded binding', async () => {
    const root = await tempRoot()
    const first = await acquireIssueDispatch({
      root,
      issue: 7,
      delivery: 'openspec-apply/event-1',
      runId: 'run-1',
      stage: 'openspec-apply',
      ttlMs: 60_000,
      taskId: 'task-7',
      sessionId: 'session-7',
      now: () => 1_000,
    })
    expect(first.acquired).toBe(true)
    expect(await readIssueDispatch(root, 7, () => 1_000)).toMatchObject({ active: true })
    // The one persistent conversation of this issue has one live dispatch. A
    // second delivery under the same run id is a different request and is
    // refused instead of destroying the first one's stage, task, and session.
    const refused = await acquireIssueDispatch({
      root,
      issue: 7,
      delivery: 'openspec-propose/event-2',
      runId: 'run-1',
      stage: 'openspec-propose',
      ttlMs: 60_000,
      now: () => 1_000,
    })
    expect(refused).toMatchObject({
      acquired: false,
      dispatch: {
        delivery: 'openspec-apply/event-1',
        stage: 'openspec-apply',
        taskId: 'task-7',
        sessionId: 'session-7',
      },
    })
    // An idempotent repeat of the same delivery keeps that binding.
    const repeat = await acquireIssueDispatch({
      root,
      issue: 7,
      delivery: 'openspec-apply/event-1',
      runId: 'run-1',
      stage: 'openspec-apply',
      ttlMs: 60_000,
      now: () => 1_500,
    })
    expect(repeat).toMatchObject({
      acquired: true,
      dispatch: { stage: 'openspec-apply', taskId: 'task-7', sessionId: 'session-7' },
    })
    // A repeat is a new grant: the earlier attempt can no longer release it.
    expect(first.dispatch.attempt).not.toBe(repeat.dispatch.attempt)
    // Release is by the same delivery identity and attempt; another delivery or
    // an earlier attempt releases nothing.
    expect(
      await releaseIssueDispatch(
        root,
        7,
        'openspec-propose/event-2',
        'run-1',
        repeat.dispatch.attempt,
        () => 1_500,
      ),
    ).toBe(false)
    expect(
      await releaseIssueDispatch(
        root,
        7,
        'openspec-apply/event-1',
        'run-1',
        first.dispatch.attempt,
        () => 1_500,
      ),
    ).toBe(false)
    expect(
      await releaseIssueDispatch(
        root,
        7,
        'openspec-apply/event-1',
        'run-1',
        repeat.dispatch.attempt,
        () => 1_500,
      ),
    ).toBe(true)

    // An expired delivery is persisted and refused to a new owner until it is
    // reconciled, then the new delivery is granted.
    await acquireIssueDispatch({
      root,
      issue: 7,
      delivery: 'openspec-apply/event-3',
      runId: 'run-1',
      stage: 'openspec-apply',
      ttlMs: 1_000,
      taskId: 'task-7',
      sessionId: 'session-8',
      now: () => 2_000,
    })
    const blocked = await acquireIssueDispatch({
      root,
      issue: 7,
      delivery: 'openspec-apply/event-4',
      runId: 'run-2',
      stage: 'openspec-apply',
      ttlMs: 60_000,
      now: () => 4_000,
    })
    expect(blocked).toMatchObject({
      acquired: false,
      expired: true,
      dispatch: { stage: 'openspec-apply', taskId: 'task-7', sessionId: 'session-8' },
    })
    expect(
      (await reconcileExpiration(root, { clock: () => 4_000, confirm: async () => true }))
        .dispatches,
    ).toMatchObject([{ issue: 7, delivery: 'openspec-apply/event-3', sessionId: 'session-8' }])
    const recovered = await acquireIssueDispatch({
      root,
      issue: 7,
      delivery: 'openspec-apply/event-4',
      runId: 'run-2',
      stage: 'openspec-apply',
      ttlMs: 60_000,
      now: () => 4_000,
    })
    expect(recovered).toMatchObject({
      acquired: true,
      dispatch: { runId: 'run-2', delivery: 'openspec-apply/event-4' },
    })
  })

  it('recovers one expired dispatch for exactly one of two concurrent runs', async () => {
    const root = await tempRoot()
    await acquireIssueDispatch({
      root,
      issue: 9,
      delivery: 'explore/event-0',
      runId: 'run-0',
      stage: 'explore',
      ttlMs: 600,
      now: () => 0,
    })
    // Both contenders see the expired but unreconciled delivery and are refused.
    const blocked = await Promise.all([
      acquireIssueDispatch({
        root,
        issue: 9,
        delivery: 'explore/event-1',
        runId: 'run-1',
        stage: 'explore',
        ttlMs: 60_000,
        now: () => 1_000,
      }),
      acquireIssueDispatch({
        root,
        issue: 9,
        delivery: 'explore/event-2',
        runId: 'run-2',
        stage: 'explore',
        ttlMs: 60_000,
        now: () => 1_000,
      }),
    ])
    expect(blocked.every((attempt) => !attempt.acquired && attempt.expired === true)).toBe(true)
    await reconcileExpiration(root, { clock: () => 1_000, confirm: async () => true })
    const [first, second] = await Promise.all([
      acquireIssueDispatch({
        root,
        issue: 9,
        delivery: 'explore/event-1',
        runId: 'run-1',
        stage: 'explore',
        ttlMs: 60_000,
        now: () => 1_000,
      }),
      acquireIssueDispatch({
        root,
        issue: 9,
        delivery: 'explore/event-2',
        runId: 'run-2',
        stage: 'explore',
        ttlMs: 60_000,
        now: () => 1_000,
      }),
    ])
    expect([first.acquired, second.acquired].filter(Boolean)).toHaveLength(1)
    const winner = first.acquired ? 'run-1' : 'run-2'
    expect((await readIssueDispatch(root, 9, () => 1_000))?.dispatch.runId).toBe(winner)
  })

  it('never replaces an expired delivery before its reconciliation', async () => {
    const root = await tempRoot()
    await acquireIssueDispatch({
      root,
      issue: 7,
      delivery: 'explore/event-1',
      runId: 'run-1',
      stage: 'explore',
      ttlMs: 1_000,
      taskId: 'task-7',
      sessionId: 'session-7',
      now: () => 1_000,
    })
    // The next delivery arrives after the first expired: it is not granted
    // while the previous delivery's session and task binding are unfinished.
    const blocked = await acquireIssueDispatch({
      root,
      issue: 7,
      delivery: 'openspec-apply/event-2',
      runId: 'run-2',
      stage: 'openspec-apply',
      ttlMs: 60_000,
      now: () => 5_000,
    })
    expect(blocked).toMatchObject({ acquired: false, expired: true })
    expect(blocked.dispatch).toMatchObject({
      stage: 'explore',
      taskId: 'task-7',
      sessionId: 'session-7',
    })
    // Its full identity is durable in the journal before any replacement.
    const recorded = (await readJournal(root))?.entries.find(
      (entry) => entry.kind === 'dispatch' && entry.phase === 'expired',
    )
    expect(recorded).toMatchObject({
      key: '7/explore/event-1',
      data: { stage: 'explore', taskId: 'task-7', sessionId: 'session-7' },
    })
    // Reconciliation returns that identity and only then is a new owner granted.
    expect(
      (await reconcileExpiration(root, { clock: () => 5_000, confirm: async () => true }))
        .dispatches,
    ).toMatchObject([{ delivery: 'explore/event-1', sessionId: 'session-7' }])
    expect((await readIssueDispatch(root, 7, () => 5_000))?.dispatch).toMatchObject({
      sessionId: 'session-7',
    })
    const granted = await acquireIssueDispatch({
      root,
      issue: 7,
      delivery: 'openspec-apply/event-2',
      runId: 'run-2',
      stage: 'openspec-apply',
      ttlMs: 60_000,
      now: () => 5_001,
    })
    expect(granted).toMatchObject({ acquired: true, dispatch: { runId: 'run-2' } })
  })

  it('persists an expired lease identity and refuses its replacement until reconciled', async () => {
    const root = await tempRoot()
    await acquireLease({
      root,
      job: 'implementation',
      runId: 'run-1',
      ttlMs: 1_000,
      now: () => 1_000,
    })
    // An expired lease that nobody reconciled authorizes no dependent work.
    const refused = await acquireLease({
      root,
      job: 'implementation',
      runId: 'run-2',
      ttlMs: 60_000,
      now: () => 5_000,
    })
    expect(refused).toMatchObject({ acquired: false, expired: true, lease: { runId: 'run-1' } })
    // The expired identity is durable in the journal, so a restart never returns
    // an empty list for the run that owned it.
    const expired = (await readJournal(root))?.entries.find(
      (entry) => entry.kind === 'lease' && entry.phase === 'expired',
    )
    expect(expired).toMatchObject({
      key: 'implementation/run-1',
      data: { runId: 'run-1', checkout: root, acquiredAt: 1_000, expiresAt: 2_000 },
    })
    expect(
      (await reconcileExpiration(root, { clock: () => 6_000, confirm: async () => true })).leases,
    ).toMatchObject([{ runId: 'run-1' }])
    await expect(
      acquireLease({
        root,
        job: 'implementation',
        runId: 'run-2',
        ttlMs: 60_000,
        now: () => 6_000,
      }),
    ).resolves.toMatchObject({ acquired: true, lease: { runId: 'run-2' } })
  })
})

describe('durable journal', () => {
  const facts: JournalInput[] = [
    {
      kind: 'reservation',
      key: '7',
      phase: 'confirmed',
      issue: 7,
      runId: 'run-1',
      at: '2026-12-14T01:00:00Z',
      data: { taskId: 'task-7' },
    },
    {
      kind: 'delivery',
      key: '7/openspec-apply/event-1',
      phase: 'attempted',
      issue: 7,
      runId: 'run-1',
      at: '2026-12-14T01:01:00Z',
      data: { stage: 'openspec-apply', sessionId: 'session-7' },
    },
    {
      kind: 'participation',
      key: '7',
      phase: 'confirmed',
      issue: 7,
      at: '2026-12-14T01:02:00Z',
      data: { mode: 'explicit', stage: 'openspec-apply' },
    },
    {
      kind: 'publication',
      key: '7/fingerprint',
      phase: 'attempted',
      issue: 7,
      runId: 'run-1',
      at: '2026-12-14T01:03:00Z',
      data: { fingerprint: 'fingerprint', labels: ['automation'] },
    },
    {
      kind: 'publication',
      key: '7/fingerprint',
      phase: 'confirmed',
      issue: 7,
      runId: 'run-1',
      at: '2026-12-14T01:04:00Z',
      data: { issue: 7, commentId: 11 },
    },
    {
      kind: 'claim',
      key: 'add-x',
      phase: 'confirmed',
      change: 'add-x',
      runId: 'run-1',
      at: '2026-12-14T01:05:00Z',
      data: { ref: 'refs/heads/automation/claim/add-x', sha: 'a'.repeat(40) },
    },
    {
      kind: 'batch',
      key: 'batch-1',
      phase: 'confirmed',
      runId: 'run-1',
      at: '2026-12-14T01:06:00Z',
      data: { changes: ['add-x'], lanes: ['add-x#1'] },
    },
    {
      kind: 'assignment',
      key: 'add-x/2/2',
      phase: 'confirmed',
      change: 'add-x',
      runId: 'run-1',
      at: '2026-12-14T01:07:00Z',
      data: {
        section: 2,
        heading: 'Lane implementation',
        worktree: 'wt-lane-1',
        tasks: ['2.1', '2.2'],
        revision: 'a'.repeat(40),
      },
    },
    {
      kind: 'review',
      key: 'review-1',
      phase: 'consumed',
      change: 'add-x',
      runId: 'run-1',
      at: '2026-12-14T01:08:00Z',
      data: { assignment: 'add-x/2/2', coverage: ['2.1', '2.2'], result: 'PASS' },
    },
    {
      kind: 'archive',
      key: 'add-x/12',
      phase: 'confirmed',
      change: 'add-x',
      runId: 'run-1',
      at: '2026-12-14T01:09:00Z',
      data: { pullRequest: 12, h1: 'b'.repeat(40), h2: 'c'.repeat(40) },
    },
    {
      kind: 'merge',
      key: '12',
      phase: 'confirmed',
      change: 'add-x',
      at: '2026-12-14T01:10:00Z',
      data: { pullRequest: 12, head: 'c'.repeat(40), base: 'main' },
    },
    {
      kind: 'release',
      key: '6.2.0',
      phase: 'confirmed',
      at: '2026-12-14T01:11:00Z',
      data: { version: '6.2.0', changes: ['add-x'] },
    },
    {
      kind: 'incident',
      key: '12/checks',
      phase: 'confirmed',
      at: '2026-12-14T01:12:00Z',
      data: { pullRequest: 12, reason: 'checks still red', escalatedAt: '2026-12-14T02:00:00Z' },
    },
  ]

  it('persists every retained fact once and reads it back in append order', async () => {
    const root = await tempRoot()
    for (const fact of facts) {
      await expect(appendJournalEntry(root, fact)).resolves.toMatchObject({ appended: true })
    }
    const journal = await readJournal(root)
    expect(journal?.version).toBe(1)
    expect(journal?.entries.map((entry) => entry.seq)).toEqual(
      facts.map((_fact, index) => index + 1),
    )
    expect(journal?.entries.map((entry) => entry.kind)).toEqual(facts.map((fact) => fact.kind))
    expect(journal?.entries.find((entry) => entry.kind === 'delivery')).toMatchObject({
      runId: 'run-1',
      issue: 7,
      data: { stage: 'openspec-apply', sessionId: 'session-7' },
    })
    // A publication is one intent and its confirmation, never a rewrite.
    expect(
      journal?.entries.filter((entry) => entry.kind === 'publication').map((entry) => entry.phase),
    ).toEqual(['attempted', 'confirmed'])
    // A retried fact is recovered, not appended twice.
    const first = facts[0] as JournalInput
    await expect(appendJournalEntry(root, first)).resolves.toMatchObject({
      appended: false,
      entry: { seq: 1 },
    })
    expect((await readJournal(root))?.entries).toHaveLength(facts.length)
    expect(JSON.parse(await readFile(journalFile(root), 'utf8'))).toMatchObject({ version: 1 })
  })

  it.each([
    ['an unknown version', { version: 2, entries: [] }, /journal version is 2, not 1/u],
    ['a malformed version', { version: '1', entries: [] }, /journal version is "1", not 1/u],
    [
      'a malformed entry',
      { version: 1, entries: [{ seq: 1, at: '2026-12-14T00:00:00Z', kind: 'claim', key: 'x' }] },
      /phase "undefined" is unknown/u,
    ],
    [
      'a foreign kind',
      {
        version: 1,
        entries: [
          { seq: 1, at: '2026-12-14T00:00:00Z', kind: 'foreign', key: 'x', phase: 'confirmed' },
        ],
      },
      /kind "foreign" is unknown/u,
    ],
  ])('fails closed on %s and never resets the journal', async (_label, value, message) => {
    const root = await tempRoot()
    const file = journalFile(root)
    await writeJsonFile(file, value)
    const stored = await readFile(file, 'utf8')
    await expect(readJournal(root)).rejects.toThrow(message)
    await expect(
      appendJournalEntry(root, { kind: 'claim', key: 'x', phase: 'confirmed' }),
    ).rejects.toThrow(message)
    expect(await readFile(file, 'utf8')).toBe(stored)
  })

  it('fails closed on unreadable journal JSON', async () => {
    const root = await tempRoot()
    await ensureStateDirectory(root)
    const file = journalFile(root)
    await writeFile(file, '{broken', 'utf8')
    await expect(readJournal(root)).rejects.toThrow(/not valid JSON/u)
    await expect(
      appendJournalEntry(root, { kind: 'claim', key: 'x', phase: 'confirmed' }),
    ).rejects.toThrow(/not valid JSON/u)
    expect(await readFile(file, 'utf8')).toBe('{broken')
  })

  it('refuses an old PASS that does not cover the dispatched assignment', async () => {
    const root = await tempRoot()
    await appendJournalEntry(root, {
      kind: 'assignment',
      key: 'add-x/2/2',
      phase: 'confirmed',
      change: 'add-x',
      runId: 'run-1',
      at: '2026-12-14T03:00:00Z',
      data: { section: 2, tasks: ['2.1', '2.2', '2.3'] },
    })
    const old = await consumeReviewEvidence(root, {
      runId: 'run-1',
      reviewId: 'review-old',
      assignment: 'add-x/2/2',
      coverage: ['2.1', '2.2', '2.3'],
      result: 'PASS',
      at: '2026-12-14T03:10:00Z',
    })
    expect(old.consumed).toBe(true)
    // The section is dispatched again with one more task assigned.
    await appendJournalEntry(root, {
      kind: 'assignment',
      key: 'add-x/2/3',
      phase: 'confirmed',
      change: 'add-x',
      runId: 'run-1',
      at: '2026-12-14T04:00:00Z',
      data: { section: 2, tasks: ['2.1', '2.2', '2.3', '2.4'] },
    })
    // The old PASS is consumed once; it cannot complete the new assignment.
    await expect(
      consumeReviewEvidence(root, {
        runId: 'run-1',
        reviewId: 'review-old',
        assignment: 'add-x/2/3',
        coverage: ['2.1', '2.2', '2.3', '2.4'],
        result: 'PASS',
      }),
    ).resolves.toMatchObject({ consumed: false, reason: 'review' })
    // A fresh review that omits the newly dispatched task is refused too.
    const partial = await consumeReviewEvidence(root, {
      runId: 'run-1',
      reviewId: 'review-partial',
      assignment: 'add-x/2/3',
      coverage: ['2.1', '2.2', '2.3'],
      result: 'PASS',
    })
    expect(partial).toMatchObject({ consumed: false, reason: 'coverage' })
    expect((partial as { readonly detail: string }).detail).toContain('2.4')
    // FINDINGS never consumes a lane, and another run owns no assignment here.
    await expect(
      consumeReviewEvidence(root, {
        runId: 'run-1',
        reviewId: 'review-findings',
        assignment: 'add-x/2/3',
        coverage: ['2.1', '2.2', '2.3', '2.4'],
        result: 'FINDINGS',
      }),
    ).resolves.toMatchObject({ consumed: false, reason: 'result' })
    await expect(
      consumeReviewEvidence(root, {
        runId: 'run-2',
        reviewId: 'review-other',
        assignment: 'add-x/2/3',
        coverage: ['2.1', '2.2', '2.3', '2.4'],
        result: 'PASS',
      }),
    ).resolves.toMatchObject({ consumed: false, reason: 'owner' })
    // A complete current PASS is consumed exactly once.
    const fresh = await consumeReviewEvidence(root, {
      runId: 'run-1',
      reviewId: 'review-fresh',
      assignment: 'add-x/2/3',
      coverage: ['2.1', '2.2', '2.3', '2.4'],
      result: 'PASS',
      at: '2026-12-14T05:00:00Z',
    })
    expect(fresh.consumed).toBe(true)
    await expect(
      consumeReviewEvidence(root, {
        runId: 'run-1',
        reviewId: 'review-fresh',
        assignment: 'add-x/2/3',
        coverage: ['2.1', '2.2', '2.3', '2.4'],
        result: 'PASS',
      }),
    ).resolves.toMatchObject({ consumed: false, reason: 'review' })
  })

  it('binds a consumed review id to its assignment and dispatched revision', async () => {
    const root = await tempRoot()
    await appendJournalEntry(root, {
      kind: 'assignment',
      key: 'add-x/r1/2/2.1',
      phase: 'confirmed',
      change: 'add-x',
      runId: 'run-1',
      at: '2026-12-14T03:00:00Z',
      data: { section: 2, tasks: ['2.1'], revision: 'r1' },
    })
    const first = await consumeReviewEvidence(root, {
      runId: 'run-1',
      reviewId: 'review-1',
      assignment: 'add-x/r1/2/2.1',
      coverage: ['2.1'],
      result: 'PASS',
      at: '2026-12-14T03:10:00Z',
    })
    if (!first.consumed) throw new Error(first.detail)
    expect(first.entry.data).toMatchObject({
      assignment: 'add-x/r1/2/2.1',
      revision: 'r1',
    })
    // The same tasks are dispatched again at another revision: the earlier
    // review id stays bound to the assignment and revision that produced it.
    await appendJournalEntry(root, {
      kind: 'assignment',
      key: 'add-x/r2/2/2.1',
      phase: 'confirmed',
      change: 'add-x',
      runId: 'run-1',
      at: '2026-12-14T04:00:00Z',
      data: { section: 2, tasks: ['2.1'], revision: 'r2' },
    })
    const reused = await consumeReviewEvidence(root, {
      runId: 'run-1',
      reviewId: 'review-1',
      assignment: 'add-x/r2/2/2.1',
      coverage: ['2.1'],
      result: 'PASS',
    })
    expect(reused).toMatchObject({ consumed: false, reason: 'review' })
    expect((reused as { readonly detail: string }).detail).toContain('add-x/r1/2/2.1')
    expect((reused as { readonly detail: string }).detail).toContain('revision r1')
  })

  it('reconciles an expired lease and issue dispatch on restart', async () => {
    const root = await tempRoot()
    await acquireLease({
      root,
      job: 'implementation',
      runId: 'run-1',
      ttlMs: 1_000,
      now: () => 1_000,
    })
    await acquireIssueDispatch({
      root,
      issue: 7,
      delivery: 'openspec-apply/event-7',
      runId: 'run-7',
      stage: 'openspec-apply',
      ttlMs: 1_000,
      now: () => 1_000,
    })
    const expired = await reconcileExpiration(root, {
      clock: () => 5_000,
      confirm: async () => true,
    })
    expect(expired.leases).toMatchObject([{ job: 'implementation', runId: 'run-1' }])
    expect(expired.dispatches).toMatchObject([
      {
        issue: 7,
        runId: 'run-7',
        delivery: 'openspec-apply/event-7',
        stage: 'openspec-apply',
      },
    ])
    const journal = await readJournal(root)
    expect(journal?.entries.filter((entry) => entry.phase === 'expired')).toMatchObject([
      {
        kind: 'lease',
        key: 'implementation/run-1',
        phase: 'expired',
        runId: 'run-1',
        data: { job: 'implementation', runId: 'run-1', checkout: root },
      },
      {
        kind: 'dispatch',
        key: '7/openspec-apply/event-7',
        phase: 'expired',
        runId: 'run-7',
        issue: 7,
        data: { delivery: 'openspec-apply/event-7', stage: 'openspec-apply' },
      },
    ])
    // A second restart reconciles nothing new; the facts are already recorded.
    expect(await reconcileExpiration(root, { clock: () => 6_000 })).toEqual({
      leases: [],
      dispatches: [],
      unreconciled: [],
    })
    expect((await readJournal(root))?.entries).toHaveLength(journal?.entries.length ?? 0)
    // The next runs recover both authorities.
    await expect(
      acquireLease({
        root,
        job: 'implementation',
        runId: 'run-2',
        ttlMs: 60_000,
        now: () => 6_000,
      }),
    ).resolves.toMatchObject({ acquired: true })
    await expect(
      acquireIssueDispatch({
        root,
        issue: 7,
        delivery: 'openspec-apply/event-8',
        runId: 'run-8',
        stage: 'openspec-apply',
        ttlMs: 60_000,
        now: () => 6_000,
      }),
    ).resolves.toMatchObject({ acquired: true, dispatch: { runId: 'run-8' } })
  })

  it('lets independent jobs, issues, and facts proceed in parallel', async () => {
    const root = await tempRoot()
    const [proposal, implementation] = await Promise.all([
      acquireLease({ root, job: 'proposal', runId: 'run-p', ttlMs: 60_000, now: () => 1_000 }),
      acquireLease({
        root,
        job: 'implementation',
        runId: 'run-i',
        ttlMs: 60_000,
        now: () => 1_000,
      }),
    ])
    expect([proposal.acquired, implementation.acquired]).toEqual([true, true])
    const [first, second] = await Promise.all([
      acquireIssueDispatch({
        root,
        issue: 1,
        delivery: 'explore/event-a',
        runId: 'run-a',
        stage: 'explore',
        ttlMs: 60_000,
        now: () => 1_000,
      }),
      acquireIssueDispatch({
        root,
        issue: 2,
        delivery: 'openspec-propose/event-b',
        runId: 'run-b',
        stage: 'openspec-propose',
        ttlMs: 60_000,
        now: () => 1_000,
      }),
    ])
    expect([first.acquired, second.acquired]).toEqual([true, true])
    const [left, right] = await Promise.all([
      appendJournalEntry(root, {
        kind: 'reservation',
        key: '1',
        phase: 'confirmed',
        issue: 1,
        at: '2026-12-14T06:00:00Z',
      }),
      appendJournalEntry(root, {
        kind: 'reservation',
        key: '2',
        phase: 'confirmed',
        issue: 2,
        at: '2026-12-14T06:00:00Z',
      }),
    ])
    expect([left.appended, right.appended]).toEqual([true, true])
    const reservations = (await readJournal(root))?.entries.filter(
      (entry) => entry.kind === 'reservation',
    )
    expect(reservations).toHaveLength(2)
    expect(reservations?.[1]?.seq).toBe((reservations?.[0]?.seq ?? 0) + 1)
  })
})

describe('attempt identity', () => {
  it('keeps one run’s attempts distinct and never releases a newer attempt', async () => {
    const root = await tempRoot()
    const first = await acquireLease({
      root,
      job: 'implementation',
      runId: 'run-1',
      ttlMs: 1_000,
      now: () => 1_000,
    })
    expect(first.acquired).toBe(true)
    // The same run acquires again after its lease expired and was reconciled:
    // that is a second attempt, not a renewal of the first.
    await reconcileExpiration(root, { clock: () => 3_000, confirm: async () => true })
    const second = await acquireLease({
      root,
      job: 'implementation',
      runId: 'run-1',
      ttlMs: 60_000,
      now: () => 3_000,
    })
    expect(second.acquired).toBe(true)
    expect(second.lease.attempt).not.toBe(first.lease.attempt)
    // A late release of the first attempt leaves the second record intact.
    expect(await releaseLease(root, 'implementation', 'run-1', first.lease.attempt)).toBe(false)
    expect(await readLease(root, 'implementation', () => 3_000)).toMatchObject({
      active: true,
      lease: { attempt: second.lease.attempt, expiresAt: 63_000 },
    })
    const journal = await readJournal(root)
    expect(
      journal?.entries.filter((entry) => entry.kind === 'lease' && entry.phase === 'expired'),
    ).toMatchObject([{ attempt: first.lease.attempt, owner: { job: 'implementation' } }])
    expect(
      journal?.entries
        .filter((entry) => entry.kind === 'lease' && entry.phase === 'confirmed')
        .map((entry) => entry.attempt),
    ).toEqual([first.lease.attempt, second.lease.attempt])
    expect(
      await releaseLease(root, 'implementation', 'run-1', second.lease.attempt, () => 3_500),
    ).toBe(true)
  })

  it('records a re-delivery under the same key and a new attempt as a new fact', async () => {
    const root = await tempRoot()
    const fact: JournalInput = {
      kind: 'delivery',
      key: '7/explore/event-1',
      phase: 'attempted',
      issue: 7,
      runId: 'run-1',
      owner: { job: 'explore', runId: 'run-1' },
      attempt: 'attempt-1',
      at: '2026-12-14T01:00:00Z',
      data: { stage: 'explore' },
    }
    expect(await appendJournalEntry(root, fact)).toMatchObject({ appended: true })
    expect(await appendJournalEntry(root, fact)).toMatchObject({ appended: false })
    const redelivered = await appendJournalEntry(root, { ...fact, attempt: 'attempt-2' })
    expect(redelivered).toMatchObject({ appended: true, entry: { attempt: 'attempt-2' } })
    expect((await readJournal(root))?.entries).toHaveLength(2)
    // An entry written before owner and attempt existed still reads.
    await writeJsonFile(journalFile(root), {
      version: 1,
      entries: [
        { seq: 3, at: '2026-12-14T00:00:00Z', kind: 'claim', key: 'one', phase: 'confirmed' },
      ],
    })
    await expect(readJournal(root)).resolves.toMatchObject({
      entries: [{ key: 'one', phase: 'confirmed' }],
    })
    await expect(
      appendJournalEntry(root, { kind: 'claim', key: 'two', phase: 'confirmed', attempt: '' }),
    ).rejects.toThrow(/attempt is empty/u)
    await expect(
      appendJournalEntry(root, {
        kind: 'claim',
        key: 'two',
        phase: 'confirmed',
        owner: { job: '', runId: 'run-1' },
      }),
    ).rejects.toThrow(/owner job is not a non-empty string/u)
  })

  it('reads the clock again after the state lock and after a slow HEAD read', async () => {
    const root = await tempRoot()
    // A live record expires at 3_000. The first clock reading builds the new
    // record; the second decides whether the stored one is live. Reusing the
    // first would grant over the still-live record.
    await writeJsonFile(leaseFile(root, 'proposal'), {
      job: 'proposal',
      runId: 'run-1',
      checkout: root,
      attempt: 'attempt-1',
      acquiredAt: 1_000,
      expiresAt: 3_000,
    })
    let reads = 0
    const sequence = (): number => (reads++ === 0 ? 2_000 : 5_000)
    const second = await acquireLease({
      root,
      job: 'proposal',
      runId: 'run-2',
      ttlMs: 60_000,
      now: sequence,
    })
    expect(second).toMatchObject({
      acquired: false,
      expired: true,
      lease: { runId: 'run-1', attempt: 'attempt-1' },
    })
    expect(reads).toBe(2)

    const lockRoot = await tempRoot()
    const git = fakeGit('automation/change/A')
    const held = await acquireCheckoutLock({
      root: lockRoot,
      job: 'proposal',
      runId: 'run-1',
      git: git.runner,
      ttlMs: 1_000,
      waitMs: 0,
      now: () => 1_000,
    })
    if (!held.acquired) throw new Error('the lock was not acquired')
    // Live at the first check, expired at the check after the HEAD reads: the
    // verification must not reuse the first reading.
    const checkReads = [1_500, 5_000]
    let checks = 0
    const clock = (): number => checkReads[Math.min(checks++, checkReads.length - 1)] as number
    await expect(
      verifyCheckoutLock({
        root: lockRoot,
        runId: 'run-1',
        job: 'proposal',
        git: git.runner,
        expectedBranch: 'automation/change/A',
        now: clock,
      }),
    ).resolves.toMatchObject({ owned: false, reason: 'expired' })
    expect(checks).toBe(2)
  })

  it('never renews an expired lock and grants only through a new acquisition', async () => {
    const root = await tempRoot()
    const git = fakeGit()
    const acquired = await acquireCheckoutLock({
      root,
      job: 'proposal',
      runId: 'run-1',
      git: git.runner,
      ttlMs: 1_000,
      waitMs: 0,
      now: () => 1_000,
    })
    if (!acquired.acquired) throw new Error('the lock was not acquired')
    expect(
      await renewCheckoutLock(
        root,
        'run-1',
        'proposal',
        acquired.lock.attempt,
        60_000,
        () => 2_000,
      ),
    ).toBe(false)
    // The refused renewal wrote nothing: the record still expires at its old time.
    expect(await readCheckoutLock(root)).toMatchObject({
      attempt: acquired.lock.attempt,
      expiresAt: 2_000,
    })
    await expect(
      verifyCheckoutLock({
        root,
        runId: 'run-1',
        job: 'proposal',
        git: git.runner,
        now: () => 2_000,
      }),
    ).resolves.toMatchObject({ owned: false, reason: 'expired' })
    const regranted = await acquireCheckoutLock({
      root,
      job: 'proposal',
      runId: 'run-1',
      git: git.runner,
      ttlMs: 5_000,
      waitMs: 0,
      now: () => 2_000,
    })
    expect(regranted.acquired).toBe(true)
    if (!regranted.acquired) throw new Error('the lock was not regranted')
    expect(regranted.lock.attempt).not.toBe(acquired.lock.attempt)
    expect(regranted.lock.expiresAt).toBe(7_000)
  })

  it('consumes an expired lease only after the caller confirms its unfinished work', async () => {
    const root = await tempRoot()
    await acquireLease({
      root,
      job: 'implementation',
      runId: 'run-1',
      ttlMs: 1_000,
      now: () => 1_000,
    })
    // A lost Create Reference response leaves a claim record and no journal
    // fact; the lease's work is unfinished until the caller checks it.
    await writeClaimRecord(root, {
      change: 'one',
      ref: 'refs/heads/automation/claim/one',
      sha: 'a'.repeat(40),
      runId: 'run-1',
      attempt: 'claim-attempt',
      acquiredAt: 1_000,
      expiresAt: 600_000,
    })
    const refused = await reconcileExpiration(root, { clock: () => 5_000 })
    expect(refused).toMatchObject({
      leases: [],
      unreconciled: [
        {
          kind: 'lease',
          unfinished: [{ kind: 'claim', change: 'one', claim: { sha: 'a'.repeat(40) } }],
        },
      ],
    })
    expect(
      (await readJournal(root))?.entries.filter(
        (entry) => entry.kind === 'lease' && entry.phase === 'consumed',
      ),
    ).toEqual([])
    const confirmed = await reconcileExpiration(root, {
      clock: () => 5_000,
      confirm: async (_fact, unfinished) => unfinished.length === 1,
    })
    expect(confirmed.leases).toMatchObject([{ runId: 'run-1' }])
    expect(confirmed.unreconciled).toEqual([])
    expect(
      (await readJournal(root))?.entries.filter(
        (entry) => entry.kind === 'lease' && entry.phase === 'consumed',
      ),
    ).toMatchObject([{ key: 'implementation/run-1' }])
  })

  it('migrates a lease and a dispatch written before attempts existed', async () => {
    const root = await tempRoot()
    // The previous shipped version wrote these records without an attempt.
    await writeJsonFile(leaseFile(root, 'implementation'), {
      job: 'implementation',
      runId: 'run-legacy',
      checkout: root,
      acquiredAt: 1_000,
      expiresAt: 2_000,
    })
    await writeJsonFile(dispatchFile(root, 7), {
      issue: 7,
      delivery: 'explore/event-1',
      runId: 'run-legacy',
      stage: 'explore',
      checkout: root,
      startedAt: 1_000,
      expiresAt: 2_000,
    })
    // A deterministic legacy attempt is read instead of an unreadable record.
    const refused = await acquireLease({
      root,
      job: 'implementation',
      runId: 'run-2',
      ttlMs: 60_000,
      now: () => 5_000,
    })
    expect(refused).toMatchObject({
      acquired: false,
      expired: true,
      lease: { runId: 'run-legacy', attempt: 'run-legacy@legacy' },
    })
    const blocked = await acquireIssueDispatch({
      root,
      issue: 7,
      delivery: 'explore/event-2',
      runId: 'run-2',
      stage: 'explore',
      ttlMs: 60_000,
      now: () => 5_000,
    })
    expect(blocked).toMatchObject({
      acquired: false,
      expired: true,
      dispatch: { runId: 'run-legacy', attempt: 'run-legacy@legacy' },
    })
    const expired = (await readJournal(root))?.entries.filter((entry) => entry.phase === 'expired')
    expect(expired).toMatchObject([
      {
        kind: 'lease',
        key: 'implementation/run-legacy',
        attempt: 'run-legacy@legacy',
        data: { runId: 'run-legacy', attempt: 'run-legacy@legacy' },
      },
      {
        kind: 'dispatch',
        key: '7/explore/event-1',
        attempt: 'run-legacy@legacy',
        data: { delivery: 'explore/event-1', attempt: 'run-legacy@legacy' },
      },
    ])
    // The normal reconciliation path clears both.
    const reconciled = await reconcileExpiration(root, {
      clock: () => 5_000,
      confirm: async () => true,
    })
    expect(reconciled.leases).toMatchObject([{ runId: 'run-legacy', attempt: 'run-legacy@legacy' }])
    expect(reconciled.dispatches).toMatchObject([
      { runId: 'run-legacy', attempt: 'run-legacy@legacy' },
    ])
    // New writes always carry a fresh attempt.
    const granted = await acquireLease({
      root,
      job: 'implementation',
      runId: 'run-2',
      ttlMs: 60_000,
      now: () => 5_000,
    })
    expect(granted.acquired).toBe(true)
    expect(granted.lease.attempt).not.toBe('run-legacy@legacy')
    const dispatch = await acquireIssueDispatch({
      root,
      issue: 7,
      delivery: 'explore/event-2',
      runId: 'run-2',
      stage: 'explore',
      ttlMs: 60_000,
      now: () => 5_000,
    })
    expect(dispatch.acquired).toBe(true)
    expect(dispatch.dispatch.attempt).not.toBe('run-legacy@legacy')
  })

  it('compare-and-set matches the expected token and lets exactly one concurrent caller win', async () => {
    const root = await tempRoot()
    const file = join(stateDirectory(root), 'dependency-cas.json')
    const first = {
      owner: { job: 'dependency-update', runId: 'run-a' },
      attempt: 'attempt-a',
      value: 1,
    }
    expect(await compareAndSwapJsonFile(file, undefined, first)).toBe(true)
    // A stale attempt against a different stored owner writes nothing.
    expect(
      await compareAndSwapJsonFile(
        file,
        { owner: { job: 'dependency-update', runId: 'run-old' }, attempt: 'attempt-old' },
        { ...first, value: 3 },
      ),
    ).toBe(false)
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(first)
    // Matching just the owner token is a compare-and-set on that token.
    const expected = { owner: first.owner, attempt: first.attempt }
    const second = { ...first, attempt: 'attempt-b', value: 2 }
    const third = { ...first, attempt: 'attempt-c', value: 4 }
    const results = await Promise.all([
      compareAndSwapJsonFile(file, expected, second),
      compareAndSwapJsonFile(file, expected, third),
    ])
    expect(results.filter(Boolean)).toHaveLength(1)
    expect([second, third]).toContainEqual(JSON.parse(await readFile(file, 'utf8')))
    // A legitimate takeover retries its compare-and-set read on conflict.
    const current = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
    expect(await compareAndSwapJsonFile(file, current, { ...current, value: 5 })).toBe(true)
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ value: 5 })
  })

  it('preserves an unreadable or corrupt issue binding instead of reserving over it', async () => {
    const root = await tempRoot()
    await reserveIssueBinding({
      root,
      repository: 'owner/repo',
      issue: 7,
      checkout: root,
      now: () => 1_000,
    })
    const file = issueBindingFile(root, 7)
    await writeFile(file, '{broken', 'utf8')
    await expect(
      reserveIssueBinding({
        root,
        repository: 'owner/repo',
        issue: 7,
        checkout: root,
        now: () => 2_000,
      }),
    ).rejects.toThrow(/not valid JSON|unreadable/u)
    expect(await readFile(file, 'utf8')).toBe('{broken')
    await expect(readIssueBinding(root, 7)).rejects.toThrow(/not valid JSON|unreadable/u)
    const malformed = JSON.stringify({ version: 1, repository: 'owner/repo', issue: 7 })
    await writeFile(file, malformed, 'utf8')
    await expect(
      reserveIssueBinding({
        root,
        repository: 'owner/repo',
        issue: 7,
        checkout: root,
        now: () => 2_000,
      }),
    ).rejects.toThrow(/unreadable|invalid/u)
    expect(await readFile(file, 'utf8')).toBe(malformed)
  })

  it('refuses to replace an already recorded issue session', async () => {
    const root = await tempRoot()
    await reserveIssueBinding({
      root,
      repository: 'owner/repo',
      issue: 7,
      checkout: root,
      now: () => 1_000,
    })
    await recordIssueSession(root, 7, 'session-original', () => 1_000)
    await expect(recordIssueSession(root, 7, 'session-replacement', () => 2_000)).rejects.toThrow(
      /already|refus/u,
    )
    expect((await readIssueBinding(root, 7))?.sessionId).toBe('session-original')
  })
})
