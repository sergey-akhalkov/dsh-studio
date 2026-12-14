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
  consumeReviewEvidence,
  emptyPublication,
  ensureStateDirectory,
  type JournalInput,
  journalFile,
  leaseFile,
  readApproval,
  readBatch,
  readCheckoutLock,
  readClaimRecord,
  readIdentity,
  readIssueDispatch,
  readJournal,
  readLease,
  readPresentation,
  readPublication,
  readRunReport,
  reconcileExpiration,
  releaseCheckoutLock,
  releaseIssueDispatch,
  releaseLease,
  renewCheckoutLock,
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
      acquiredAt: 1,
      expiresAt: 2,
    }
    await writeClaimRecord(root, claim)
    expect(await readClaimRecord(root, 'one')).toEqual(claim)
    await clearClaimRecord(root, 'one')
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
      now: 1_000,
    })
    expect(first.acquired).toBe(true)
    const refused = await acquireLease({
      root,
      job: 'proposal',
      runId: 'run-2',
      ttlMs: 60_000,
      now: 1_000,
    })
    expect(refused.acquired).toBe(false)
    expect(refused.lease.runId).toBe('run-1')
    expect(await readLease(root, 'proposal', 1_000)).toMatchObject({ active: true })

    expect(await releaseLease(root, 'proposal', 'run-2')).toBe(false)
    expect(await releaseLease(root, 'proposal', 'run-1')).toBe(true)

    await acquireLease({ root, job: 'proposal', runId: 'run-1', ttlMs: 1_000, now: 2_000 })
    const recovered = await acquireLease({
      root,
      job: 'proposal',
      runId: 'run-2',
      ttlMs: 60_000,
      now: 4_000,
    })
    expect(recovered.acquired).toBe(true)
    expect(recovered.lease.runId).toBe('run-2')
    // A stale record without a live owner never refuses the next scheduler.
    expect(await readLease(root, 'proposal', 4_000)).toMatchObject({ active: true })
  })

  it('recovers one expired lease for exactly one of two concurrent runs', async () => {
    const root = await tempRoot()
    await acquireLease({ root, job: 'proposal', runId: 'run-0', ttlMs: 600, now: 0 })
    const [first, second] = await Promise.all([
      acquireLease({ root, job: 'proposal', runId: 'run-1', ttlMs: 60_000, now: 1_000 }),
      acquireLease({ root, job: 'proposal', runId: 'run-2', ttlMs: 60_000, now: 1_000 }),
    ])
    expect([first.acquired, second.acquired].filter(Boolean)).toHaveLength(1)
    const winner = first.acquired ? 'run-1' : 'run-2'
    // The winner's record is the surviving one; recovery never overwrites it.
    expect((await readLease(root, 'proposal', 1_000))?.lease.runId).toBe(winner)
  })

  it('recovers an expired lease under a stale guard for exactly one run', async () => {
    const root = await tempRoot()
    await acquireLease({ root, job: 'proposal', runId: 'run-0', ttlMs: 600, now: 0 })
    // A dead process left its guard behind; both contenders see the same stale
    // instance and must not delete the guard the other one installs.
    await staleGuard(`${leaseFile(root, 'proposal')}.guard`)
    const [first, second] = await Promise.all([
      acquireLease({ root, job: 'proposal', runId: 'run-1', ttlMs: 60_000, now: 1_000 }),
      acquireLease({ root, job: 'proposal', runId: 'run-2', ttlMs: 60_000, now: 1_000 }),
    ])
    expect([first.acquired, second.acquired].filter(Boolean)).toHaveLength(1)
    const winner = first.acquired ? 'run-1' : 'run-2'
    const stored = await readLease(root, 'proposal', 1_000)
    expect(stored?.lease.runId).toBe(winner)
    // The loser's release is false: only the recorded owner can release.
    expect(await releaseLease(root, 'proposal', winner === 'run-1' ? 'run-2' : 'run-1')).toBe(false)
    expect(await releaseLease(root, 'proposal', winner)).toBe(true)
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

    const busy = await acquireCheckoutLock({
      root,
      job: 'implementation',
      runId: 'run-2',
      git: git.runner,
      ttlMs: 60_000,
      waitMs: 0,
    })
    expect(busy).toMatchObject({ acquired: false, reason: 'busy', holder: { runId: 'run-1' } })

    expect(await releaseCheckoutLock(root, 'run-1', 'proposal')).toBe(true)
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
    await acquireCheckoutLock({
      root,
      job: 'proposal',
      runId: 'run-1',
      git: git.runner,
      ttlMs: 60_000,
      waitMs: 0,
      now: () => now,
    })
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
          await releaseCheckoutLock(root, 'run-1', 'proposal')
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
    expect(await releaseCheckoutLock(root, 'run-0', 'proposal')).toBe(false)
    expect(await releaseCheckoutLock(root, owners[0] as string, 'monitor')).toBe(true)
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
    expect(await releaseCheckoutLock(root, 'run-0', 'proposal')).toBe(false)
    expect(await releaseCheckoutLock(root, winner, 'monitor')).toBe(true)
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
      now: 1_500,
      expectedBranch: 'automation/change/A',
    })
    expect(held).toMatchObject({ owned: true, branch: 'automation/change/A' })
    const moved = await verifyCheckoutLock({
      root,
      runId: 'run-1',
      git: git.runner,
      now: 1_500,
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
      verifyCheckoutLock({ root, runId: 'run-1', git: git.runner, now: 3_000 }),
    ).resolves.toMatchObject({ owned: false, reason: 'foreign', holder: { runId: 'run-2' } })
    await expect(
      verifyCheckoutLock({ root, runId: 'run-2', git: git.runner, now: 3_000 }),
    ).resolves.toMatchObject({ owned: true })
    await releaseCheckoutLock(root, 'run-2', 'proposal')
    await expect(
      verifyCheckoutLock({ root, runId: 'run-1', git: git.runner, now: 3_000 }),
    ).resolves.toMatchObject({ owned: false, reason: 'missing' })
    // A lock of ours that expired but nobody recovered is reported as expired.
    await acquireCheckoutLock({
      root,
      job: 'proposal',
      runId: 'run-3',
      git: git.runner,
      ttlMs: 1_000,
      waitMs: 0,
      now: () => 3_000,
    })
    await expect(
      verifyCheckoutLock({ root, runId: 'run-3', git: git.runner, now: 5_000 }),
    ).resolves.toMatchObject({ owned: false, reason: 'expired', holder: { runId: 'run-3' } })
    await releaseCheckoutLock(root, 'run-3', 'proposal')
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
    expect(await renewCheckoutLock(root, 'run-1', 'implementation', 60_000, 1_000)).toBe(false)
    expect(await renewCheckoutLock(root, 'run-1', 'proposal', 60_000, 1_000)).toBe(true)
    expect(await releaseCheckoutLock(root, 'run-1', 'implementation')).toBe(false)
    expect(await readCheckoutLock(root)).toMatchObject({ job: 'proposal', runId: 'run-1' })
    await expect(
      verifyCheckoutLock({
        root,
        runId: 'run-1',
        job: 'implementation',
        git: git.runner,
        now: 1_500,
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
    expect(await releaseCheckoutLock(root, 'run-1', 'proposal')).toBe(true)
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
    expect(await releaseCheckoutLock(root, 'run-1', 'proposal')).toBe(true)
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
      now: 1_000,
    })
    expect(first.acquired).toBe(true)
    expect(await readIssueDispatch(root, 7, 1_000)).toMatchObject({ active: true })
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
      now: 1_000,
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
      now: 1_500,
    })
    expect(repeat).toMatchObject({
      acquired: true,
      dispatch: { stage: 'openspec-apply', taskId: 'task-7', sessionId: 'session-7' },
    })
    // Release is by the same delivery identity; another delivery releases nothing.
    expect(await releaseIssueDispatch(root, 7, 'openspec-propose/event-2', 1_500)).toBe(false)
    expect(await releaseIssueDispatch(root, 7, 'openspec-apply/event-1', 1_500)).toBe(true)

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
      now: 2_000,
    })
    const blocked = await acquireIssueDispatch({
      root,
      issue: 7,
      delivery: 'openspec-apply/event-4',
      runId: 'run-2',
      stage: 'openspec-apply',
      ttlMs: 60_000,
      now: 4_000,
    })
    expect(blocked).toMatchObject({
      acquired: false,
      expired: true,
      dispatch: { stage: 'openspec-apply', taskId: 'task-7', sessionId: 'session-8' },
    })
    expect((await reconcileExpiration(root, 4_000)).dispatches).toMatchObject([
      { issue: 7, delivery: 'openspec-apply/event-3', sessionId: 'session-8' },
    ])
    const recovered = await acquireIssueDispatch({
      root,
      issue: 7,
      delivery: 'openspec-apply/event-4',
      runId: 'run-2',
      stage: 'openspec-apply',
      ttlMs: 60_000,
      now: 4_000,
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
      now: 0,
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
        now: 1_000,
      }),
      acquireIssueDispatch({
        root,
        issue: 9,
        delivery: 'explore/event-2',
        runId: 'run-2',
        stage: 'explore',
        ttlMs: 60_000,
        now: 1_000,
      }),
    ])
    expect(blocked.every((attempt) => !attempt.acquired && attempt.expired === true)).toBe(true)
    await reconcileExpiration(root, 1_000)
    const [first, second] = await Promise.all([
      acquireIssueDispatch({
        root,
        issue: 9,
        delivery: 'explore/event-1',
        runId: 'run-1',
        stage: 'explore',
        ttlMs: 60_000,
        now: 1_000,
      }),
      acquireIssueDispatch({
        root,
        issue: 9,
        delivery: 'explore/event-2',
        runId: 'run-2',
        stage: 'explore',
        ttlMs: 60_000,
        now: 1_000,
      }),
    ])
    expect([first.acquired, second.acquired].filter(Boolean)).toHaveLength(1)
    const winner = first.acquired ? 'run-1' : 'run-2'
    expect((await readIssueDispatch(root, 9, 1_000))?.dispatch.runId).toBe(winner)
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
      now: 1_000,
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
      now: 5_000,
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
    expect((await reconcileExpiration(root, 5_000)).dispatches).toMatchObject([
      { delivery: 'explore/event-1', sessionId: 'session-7' },
    ])
    expect((await readIssueDispatch(root, 7, 5_000))?.dispatch).toMatchObject({
      sessionId: 'session-7',
    })
    const granted = await acquireIssueDispatch({
      root,
      issue: 7,
      delivery: 'openspec-apply/event-2',
      runId: 'run-2',
      stage: 'openspec-apply',
      ttlMs: 60_000,
      now: 5_001,
    })
    expect(granted).toMatchObject({ acquired: true, dispatch: { runId: 'run-2' } })
  })

  it('persists an expired lease identity before the next run replaces it', async () => {
    const root = await tempRoot()
    await acquireLease({ root, job: 'implementation', runId: 'run-1', ttlMs: 1_000, now: 1_000 })
    await expect(
      acquireLease({ root, job: 'implementation', runId: 'run-2', ttlMs: 60_000, now: 5_000 }),
    ).resolves.toMatchObject({ acquired: true })
    // The replaced lease is still reconcilable from the journal, so a restart
    // never returns empty lists for the run that owned it.
    const expired = (await readJournal(root))?.entries.find(
      (entry) => entry.kind === 'lease' && entry.phase === 'expired',
    )
    expect(expired).toMatchObject({
      key: 'implementation/run-1',
      data: { runId: 'run-1', checkout: root, acquiredAt: 1_000, expiresAt: 2_000 },
    })
    expect((await reconcileExpiration(root, 6_000)).leases).toMatchObject([{ runId: 'run-1' }])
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
      now: 1_000,
    })
    await acquireIssueDispatch({
      root,
      issue: 7,
      delivery: 'openspec-apply/event-7',
      runId: 'run-7',
      stage: 'openspec-apply',
      ttlMs: 1_000,
      now: 1_000,
    })
    const expired = await reconcileExpiration(root, 5_000)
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
    expect(await reconcileExpiration(root, 6_000)).toEqual({ leases: [], dispatches: [] })
    expect((await readJournal(root))?.entries).toHaveLength(journal?.entries.length ?? 0)
    // The next runs recover both authorities.
    await expect(
      acquireLease({ root, job: 'implementation', runId: 'run-2', ttlMs: 60_000, now: 6_000 }),
    ).resolves.toMatchObject({ acquired: true })
    await expect(
      acquireIssueDispatch({
        root,
        issue: 7,
        delivery: 'openspec-apply/event-8',
        runId: 'run-8',
        stage: 'openspec-apply',
        ttlMs: 60_000,
        now: 6_000,
      }),
    ).resolves.toMatchObject({ acquired: true, dispatch: { runId: 'run-8' } })
  })

  it('lets independent jobs, issues, and facts proceed in parallel', async () => {
    const root = await tempRoot()
    const [proposal, implementation] = await Promise.all([
      acquireLease({ root, job: 'proposal', runId: 'run-p', ttlMs: 60_000, now: 1_000 }),
      acquireLease({ root, job: 'implementation', runId: 'run-i', ttlMs: 60_000, now: 1_000 }),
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
        now: 1_000,
      }),
      acquireIssueDispatch({
        root,
        issue: 2,
        delivery: 'openspec-propose/event-b',
        runId: 'run-b',
        stage: 'openspec-propose',
        ttlMs: 60_000,
        now: 1_000,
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
