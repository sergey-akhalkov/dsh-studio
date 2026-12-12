import { mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CommandRunner } from '../src/host/command.ts'
import { defaultCommandRunner } from '../src/host/command.ts'
import {
  acquireCheckoutLock,
  acquireLease,
  checkoutLockFile,
  clearClaimRecord,
  emptyPublication,
  ensureStateDirectory,
  leaseFile,
  readApproval,
  readBatch,
  readClaimRecord,
  readIdentity,
  readLease,
  readPresentation,
  readPublication,
  readRunReport,
  releaseCheckoutLock,
  releaseLease,
  stateDirectory,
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

function fakeGit(branch = 'automation/change/A') {
  const calls: string[][] = []
  const runner: CommandRunner = {
    run(command, args) {
      calls.push([command, ...args])
      return Promise.resolve({ exitCode: 0, stdout: `${branch}\n`, stderr: '' })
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

    expect(await releaseCheckoutLock(root, 'run-1')).toBe(true)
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
          await releaseCheckoutLock(root, 'run-1')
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
    expect(await releaseCheckoutLock(root, 'run-0')).toBe(false)
    expect(await releaseCheckoutLock(root, owners[0] as string)).toBe(true)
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
    expect(await releaseCheckoutLock(root, 'run-0')).toBe(false)
    expect(await releaseCheckoutLock(root, winner)).toBe(true)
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
})
