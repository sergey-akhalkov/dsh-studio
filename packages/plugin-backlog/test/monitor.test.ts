import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { evaluateIntegrationReadiness } from '../../plugin-workflows/src/host/integration-readiness.ts'
import type { CommandResult, CommandRunner } from '../src/host/command.ts'
import { parseBacklogConfig } from '../src/host/config.ts'
import type { GithubApi } from '../src/host/github.ts'
import type {
  AutomationReceiptApi,
  MergeGateApi,
  ReviewStatusApi,
} from '../src/host/implementation.ts'
import {
  acceptedMonitorApproval,
  buildMonitorTool,
  failedAttemptKeys,
  ignoredReviewLines,
  type MonitorEntry,
  monitorChecksGreen,
  outstandingRemarks,
  planMonitor,
  pullRequestKind,
  remarkReplyConfirmed,
  replyMarker,
} from '../src/host/monitor.ts'
import {
  readApproval,
  readIssueBinding,
  readMonitorRecord,
  readPresentation,
  writeApproval,
  writeIdentity,
  writeIssueBinding,
  writeMonitorRecord,
  writePresentation,
} from '../src/host/state.ts'

const NOW = Date.parse('2026-01-01T12:00:00.000Z')
const HEAD = 'a'.repeat(40)
const NEXT = 'b'.repeat(40)
const BEFORE = '0'.repeat(40)
const PRESENTED_AT = '2026-01-01T00:00:00.000Z'
const APPROVED_AT = '2026-01-01T01:00:00.000Z'
const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

describe('integration readiness, base updates, and final merge authorization', () => {
  const ready = {
    readiness: { ready: true, state: 'ready', detail: '', remedy: '' },
    state: 'ready' as const,
  }
  const notReady = {
    readiness: {
      ready: false,
      state: 'incomplete',
      detail: 'dispatched lane "auth#1" delivered no head',
      remedy: 'merge lane "auth#1" into the change branch before integration review',
    },
    state: 'ready' as const,
  }

  async function approvedH1(overrides: Parameters<typeof harness>[0] = {}) {
    const current = await harness(overrides)
    await writePresentation(current.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await writeApproval(current.root, 5, {
      reviewId: 5,
      commitSha: HEAD,
      approvedAt: APPROVED_AT,
    })
    await writeMonitorRecord(current.root, 5, { processedReviews: [5] })
    return current
  }

  async function approvedArchiveH1(overrides: Parameters<typeof harness>[0] = {}) {
    const current = await harness({
      reviews: [
        {
          id: 5,
          user: { login: 'owner' },
          state: 'APPROVED',
          commit_id: BEFORE,
          submitted_at: APPROVED_AT,
        },
      ],
      ...overrides,
    })
    await writePresentation(current.root, 5, {
      headSha: BEFORE,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await writeApproval(current.root, 5, {
      reviewId: 5,
      commitSha: BEFORE,
      approvedAt: APPROVED_AT,
    })
    await writeMonitorRecord(current.root, 5, { processedReviews: [5] })
    return current
  }

  it('waits for ineligible readiness and requests one explicit integration start when ready', async () => {
    const current = await approvedH1()
    current.reviews.integrationPass = () => Promise.resolve(false)
    current.reviews.integrationStatus = () => Promise.resolve(notReady)
    const blocked = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string; reasons: string[] }>
    }
    expect(blocked.decisions[0]?.action).toBe('wait')
    expect(blocked.decisions[0]?.reasons.join(' ')).toContain('delivered no head')
    expect(await current.tool.execute({ action: 'review', pullRequest: 5 }, EXEC)).toMatchObject({
      ok: false,
    })
    current.reviews.integrationStatus = () => Promise.resolve(ready)
    const eligible = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(eligible.decisions[0]?.action).toBe('review')
    const started = (await current.tool.execute({ action: 'review', pullRequest: 5 }, EXEC)) as {
      ok?: boolean
      reviewStart?: unknown
      command?: string
    }
    expect(started.reviewStart).toEqual({ definition: 'integration-review', change: 'auth' })
    expect(started.command).toContain('workflows(action: "start"')
  })

  it('waits after H1 with each shared readiness refusal and starts no integration review', async () => {
    const current = await approvedH1()
    current.reviews.integrationPass = () => Promise.resolve(false)
    const cases = [
      ['task "1.1" has no current task-review PASS', 'dispatch and approve the missing task'],
      ['the whole-spec PASS is stale', 'run the spec review again'],
      ['the Git index has unresolved entries: src/engine.ts', 'complete or abort the merge'],
      ['dispatched lane "auth#1" delivered no head', 'merge the lane delivery'],
    ] as const
    for (const [detail, remedy] of cases) {
      current.reviews.integrationStatus = () =>
        Promise.resolve({
          readiness: { ready: false, state: 'incomplete' as const, detail, remedy },
          state: 'ready' as const,
        })
      const scanned = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
        decisions: Array<{ action: string; reasons: string[] }>
      }
      expect(scanned.decisions[0]?.action, detail).toBe('wait')
      expect(scanned.decisions[0]?.reasons.join(' '), detail).toContain(detail)
      const review = (await current.tool.execute({ action: 'review', pullRequest: 5 }, EXEC)) as {
        ok?: boolean
        reviewStart?: unknown
      }
      expect(review.ok, detail).toBe(false)
      expect(review.reviewStart, detail).toBeUndefined()
    }
  })

  it('uses the merge gate for a clean base update and preserves the integration PASS', async () => {
    const calls: unknown[] = []
    let head = HEAD
    const current = await approvedH1({
      mergeable: 'CONFLICTING',
      mergeGate: {
        authorize: () => Promise.resolve({ ok: true as const }),
        baseUpdate: (input) => {
          calls.push(input)
          head = NEXT
          return Promise.resolve({
            ok: true as const,
            head: NEXT,
            transition: 'updated' as const,
          })
        },
      },
    })
    current.git.run = async (command, args) => {
      const stub = new Stub((cmd, argv) =>
        cmd === 'git' && argv[0] === 'worktree' && argv[1] === 'list'
          ? worktreeListing(current.root)
          : cmd === 'git' && argv[0] === 'remote' && argv[1] === 'get-url'
            ? ok('https://github.com/owner/repo.git\n')
            : cmd === 'git' && argv[0] === 'rev-parse'
              ? ok(argv[1] === '--abbrev-ref' ? 'automation/impl/auth\n' : `${head}\n`)
              : ok(),
      )
      const result = await stub.run(command, args)
      current.git.calls.push(...stub.calls)
      return result
    }
    const { acquireCheckoutLock } = await import('../src/host/state.ts')
    const lockGit = new Stub((command, args) =>
      command === 'git' && args[0] === 'rev-parse' ? ok('automation/impl/auth\n') : ok(),
    )
    await acquireCheckoutLock({
      root: current.root,
      job: 'monitor',
      runId: 'run-1',
      git: lockGit,
      ttlMs: 600_000,
      waitMs: 0,
      now: () => NOW,
    })
    const updated = (await current.tool.execute(
      { action: 'update', pullRequest: 5, runId: 'run-1' },
      EXEC,
    )) as Record<string, unknown>
    expect(updated).toMatchObject({ ok: true, head: NEXT })
    expect(updated.revalidate).toBeUndefined()
    expect(calls).toEqual([
      expect.objectContaining({
        workspace: workspaceOf(current.root),
        change: 'auth',
        branch: 'automation/impl/auth',
        base: 'origin/main',
      }),
    ])
    expect(current.git.calls.some((call) => call.args[0] === 'push')).toBe(true)
    expect(
      current.git.calls.some((call) => call.args[0] === 'push' && call.args.includes('--force')),
    ).toBe(false)
  })

  it('requests no integration review after a clean base update while task review is live', async () => {
    for (const transition of ['updated', 'no-op'] as const) {
      let head = HEAD
      const next = 'c'.repeat(40)
      const current = await approvedH1({
        mergeable: 'CONFLICTING',
        mergeGate: {
          authorize: () => Promise.resolve({ ok: true as const }),
          baseUpdate: () => {
            if (transition === 'updated') head = next
            return Promise.resolve({
              ok: true as const,
              head: transition === 'updated' ? next : HEAD,
              transition,
            })
          },
        },
      })
      current.reviews.integrationPass = () => Promise.resolve(false)
      current.reviews.integrationStatus = () =>
        Promise.resolve({
          readiness: {
            ready: false,
            state: 'incomplete',
            detail: 'task review for "auth#1" is live',
            remedy: 'wait for the task review to settle',
          },
          state: 'ready' as const,
        })
      current.git.run = async (command, args) => {
        const stub = new Stub((cmd, argv) =>
          cmd === 'git' && argv[0] === 'worktree' && argv[1] === 'list'
            ? worktreeListing(current.root)
            : cmd === 'git' && argv[0] === 'remote' && argv[1] === 'get-url'
              ? ok('https://github.com/owner/repo.git\n')
              : cmd === 'git' && argv[0] === 'rev-parse'
                ? ok(argv[1] === '--abbrev-ref' ? 'automation/impl/auth\n' : `${head}\n`)
                : ok(),
        )
        const result = await stub.run(command, args)
        current.git.calls.push(...stub.calls)
        return result
      }
      const { acquireCheckoutLock } = await import('../src/host/state.ts')
      const lockGit = new Stub((command, args) =>
        command === 'git' && args[0] === 'rev-parse' ? ok('automation/impl/auth\n') : ok(),
      )
      await acquireCheckoutLock({
        root: current.root,
        job: 'monitor',
        runId: 'run-1',
        git: lockGit,
        ttlMs: 600_000,
        waitMs: 0,
        now: () => NOW,
      })
      const result = (await current.tool.execute(
        { action: 'update', pullRequest: 5, runId: 'run-1' },
        EXEC,
      )) as Record<string, unknown>
      expect(result).toMatchObject({
        ok: true,
        head: transition === 'updated' ? next : HEAD,
      })
      expect(result.revalidate).toBeUndefined()
      expect(result.unchanged === true).toBe(transition === 'no-op')
      expect(current.git.calls.some((call) => call.args[0] === 'push')).toBe(
        transition === 'updated',
      )
    }
  })

  it('requests a missing integration review after a no-op only with ready evidence and current approval', async () => {
    const current = await approvedH1({
      mergeable: 'CONFLICTING',
      mergeGate: {
        authorize: () => Promise.resolve({ ok: true as const }),
        baseUpdate: () =>
          Promise.resolve({ ok: true as const, head: HEAD, transition: 'no-op' as const }),
      },
    })
    current.reviews.integrationPass = () => Promise.resolve(false)
    current.git.run = async (command, args) => {
      const stub = new Stub((cmd, argv) =>
        cmd === 'git' && argv[0] === 'worktree' && argv[1] === 'list'
          ? worktreeListing(current.root)
          : cmd === 'git' && argv[0] === 'remote' && argv[1] === 'get-url'
            ? ok('https://github.com/owner/repo.git\n')
            : cmd === 'git' && argv[0] === 'rev-parse'
              ? ok(argv[1] === '--abbrev-ref' ? 'automation/impl/auth\n' : `${HEAD}\n`)
              : ok(),
      )
      const result = await stub.run(command, args)
      current.git.calls.push(...stub.calls)
      return result
    }
    const { acquireCheckoutLock } = await import('../src/host/state.ts')
    const lockGit = new Stub((command, args) =>
      command === 'git' && args[0] === 'rev-parse' ? ok('automation/impl/auth\n') : ok(),
    )
    await acquireCheckoutLock({
      root: current.root,
      job: 'monitor',
      runId: 'run-1',
      git: lockGit,
      ttlMs: 600_000,
      waitMs: 0,
      now: () => NOW,
    })
    const result = (await current.tool.execute(
      { action: 'update', pullRequest: 5, runId: 'run-1' },
      EXEC,
    )) as Record<string, unknown>
    expect(result).toMatchObject({
      ok: true,
      unchanged: true,
      revalidate: { change: 'auth', definition: 'integration-review' },
    })
  })

  it('persists a conflict obligation without pushing and resumes an ordinary push after resolution', async () => {
    let conflict = true
    let head = HEAD
    const obligation = { baseHead: NEXT, branchHead: HEAD }
    const current = await approvedH1({
      mergeable: 'CONFLICTING',
      mergeGate: {
        authorize: () => Promise.resolve({ ok: true as const }),
        baseUpdate: () =>
          Promise.resolve(
            conflict
              ? {
                  ok: false as const,
                  reason: 'the automatic merge conflicts with the base',
                  conflict: obligation,
                }
              : (() => {
                  head = NEXT
                  return { ok: true as const, head: NEXT, transition: 'updated' as const }
                })(),
          ),
      },
    })
    current.git.run = async (command, args) => {
      const stub = new Stub((cmd, argv) =>
        cmd === 'git' && argv[0] === 'worktree' && argv[1] === 'list'
          ? worktreeListing(current.root)
          : cmd === 'git' && argv[0] === 'remote' && argv[1] === 'get-url'
            ? ok('https://github.com/owner/repo.git\n')
            : cmd === 'git' && argv[0] === 'rev-parse'
              ? ok(argv[1] === '--abbrev-ref' ? 'automation/impl/auth\n' : `${head}\n`)
              : ok(),
      )
      const result = await stub.run(command, args)
      current.git.calls.push(...stub.calls)
      return result
    }
    const { acquireCheckoutLock } = await import('../src/host/state.ts')
    const lockGit = new Stub((command, args) =>
      command === 'git' && args[0] === 'rev-parse' ? ok('automation/impl/auth\n') : ok(),
    )
    await acquireCheckoutLock({
      root: current.root,
      job: 'monitor',
      runId: 'run-1',
      git: lockGit,
      ttlMs: 600_000,
      waitMs: 0,
      now: () => NOW,
    })
    const refused = (await current.tool.execute(
      { action: 'update', pullRequest: 5, runId: 'run-1' },
      EXEC,
    )) as Record<string, unknown>
    expect(refused).toMatchObject({ ok: false, conflict: true, obligation })
    expect(current.git.calls.some((call) => call.args[0] === 'push')).toBe(false)
    conflict = false
    const resumed = (await current.tool.execute(
      { action: 'update', pullRequest: 5, runId: 'run-1' },
      EXEC,
    )) as Record<string, unknown>
    expect(resumed).toMatchObject({ ok: true, head: NEXT })
    expect(current.git.calls.some((call) => call.args[0] === 'push')).toBe(true)
    expect(
      current.git.calls.some((call) => call.args[0] === 'push' && call.args.includes('--force')),
    ).toBe(false)
  })

  it('authorizes the live implementation pair immediately before gh pr merge and refuses on denial', async () => {
    const events: string[] = []
    const authorized: unknown[] = []
    let allow = true
    const current = await approvedArchiveH1({
      mergeGate: {
        authorize: (input) => {
          events.push('authorize')
          authorized.push(input)
          return Promise.resolve(
            allow
              ? { ok: true as const }
              : { ok: false as const, reason: 'the current integration-review PASS is missing' },
          )
        },
        baseUpdate: () =>
          Promise.resolve({ ok: true as const, head: HEAD, transition: 'no-op' as const }),
      },
    })
    await writeMonitorRecord(current.root, 5, {
      processedReviews: [5],
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: BEFORE,
        h2: HEAD,
        verified: true as const,
        archivedAt: APPROVED_AT,
      },
    })
    addArchiveProof(current.git, BEFORE, HEAD)
    const originalGhRun = current.gh.run.bind(current.gh)
    current.gh.run = async (command: string, args: readonly string[]) => {
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'merge') events.push('merge')
      return await originalGhRun(command, args)
    }
    const merged = (await current.tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)) as {
      ok: boolean
    }
    expect(merged.ok).toBe(true)
    expect(events).toEqual(['authorize', 'merge'])
    expect(authorized[0]).toEqual({
      workspace: workspaceOf(current.root),
      change: 'auth',
      branch: 'automation/impl/auth',
      base: 'origin/main',
    })
    events.length = 0
    allow = false
    const denied = (await current.tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)) as {
      ok: boolean
      reason?: string
    }
    expect(denied.ok).toBe(false)
    expect(denied.reason).toContain('integration-review PASS')
    expect(events).toEqual(['authorize'])
    expect(current.gh.calls.filter((call) => call.args[1] === 'merge')).toHaveLength(1)
  })

  it('refuses a merge when either remote head moves after authorization', async () => {
    for (const moved of ['base', 'head'] as const) {
      const baseBefore = 'd'.repeat(40)
      const baseAfter = 'e'.repeat(40)
      const headAfter = 'f'.repeat(40)
      const events: string[] = []
      let views = 0
      const current = await approvedArchiveH1({
        mergeGate: {
          authorize: () => {
            events.push('authorize')
            return Promise.resolve({ ok: true as const })
          },
          baseUpdate: () =>
            Promise.resolve({ ok: true as const, head: HEAD, transition: 'no-op' as const }),
        },
      })
      await writeMonitorRecord(current.root, 5, {
        processedReviews: [5],
        archive: {
          change: 'auth',
          pullRequest: 5,
          h1: BEFORE,
          h2: HEAD,
          verified: true as const,
          archivedAt: APPROVED_AT,
        },
      })
      current.git.run = async (command, args) => {
        const stub = new Stub((cmd, argv) => {
          if (cmd === 'git' && argv[0] === 'worktree' && argv[1] === 'list') {
            return worktreeListing(current.root)
          }
          if (cmd === 'git' && argv[0] === 'rev-parse' && argv[1] === '--abbrev-ref') {
            return ok('automation/impl/auth\n')
          }
          if (cmd === 'git' && argv[0] === 'rev-parse' && argv[1] === 'refs/remotes/origin/main') {
            return ok(`${baseBefore}\n`)
          }
          if (cmd === 'git' && argv[0] === 'rev-parse') {
            return ok(`${HEAD}\n`)
          }
          return argv[0] === 'push' ? ok() : ok()
        })
        const result = await stub.run(command, args)
        current.git.calls.push(...stub.calls)
        return result
      }
      addArchiveProof(current.git, BEFORE, HEAD)
      const originalGhost = current.gh.run.bind(current.gh)
      current.gh.run = async (command, args) => {
        if (
          command === 'gh' &&
          args[0] === 'pr' &&
          args[1] === 'view' &&
          args.includes('headRefName,headRefOid,baseRefName,baseRefOid,state')
        ) {
          views += 1
          return ok(
            JSON.stringify({
              headRefName: 'automation/impl/auth',
              headRefOid: moved === 'head' && views > 1 ? headAfter : HEAD,
              baseRefName: 'main',
              baseRefOid: moved === 'base' && views > 1 ? baseAfter : baseBefore,
              state: 'OPEN',
            }),
          )
        }
        return await originalGhost(command, args)
      }
      const result = (await current.tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)) as {
        ok: boolean
        reason?: string
      }
      expect(result.ok, moved).toBe(false)
      expect(result.reason, moved).toMatch(/moved|live pair/u)
      expect(events, moved).toEqual(['authorize'])
      expect(
        current.gh.calls.some((call) => call.args[0] === 'pr' && call.args[1] === 'merge'),
        moved,
      ).toBe(false)
    }
  })

  it('refuses incompatible merge-gate contracts and non-boolean acknowledgements', async () => {
    const incompatibleGate = await approvedArchiveH1({
      mergeGate: {
        authorize: () =>
          Promise.resolve({ ok: 'false', reason: 'incompatible contract' } as unknown as {
            readonly ok: true
          }),
        baseUpdate: () =>
          Promise.resolve({ ok: true as const, head: HEAD, transition: 'no-op' as const }),
      },
    })
    await writeMonitorRecord(incompatibleGate.root, 5, {
      processedReviews: [5],
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: BEFORE,
        h2: HEAD,
        verified: true as const,
        archivedAt: APPROVED_AT,
      },
    })
    addArchiveProof(incompatibleGate.git, BEFORE, HEAD)
    const mergeResult = (await incompatibleGate.tool.execute(
      { action: 'merge', pullRequest: 5 },
      EXEC,
    )) as { ok: boolean; reason?: string }
    expect(mergeResult.ok).toBe(false)
    expect(mergeResult.reason).toContain('incompatible authorization response')
    expect(
      incompatibleGate.gh.calls.some((call) => call.args[0] === 'pr' && call.args[1] === 'merge'),
    ).toBe(false)

    const missingMethod = buildMonitorTool({
      resolveRoot: () => incompatibleGate.root,
      gh: incompatibleGate.gh,
      git: incompatibleGate.git,
      token: () => Promise.resolve('app-token'),
      api: incompatibleGate.api,
      receipts: () => incompatibleGate.receipts,
      reviews: () => incompatibleGate.reviews,
      mergeGate: () =>
        ({ authorize: () => Promise.resolve({ ok: true }) }) as unknown as MergeGateApi,
      readConfig: () => ({
        ...parseBacklogConfig(undefined, incompatibleGate.root),
        repository: 'owner/repo',
      }),
      now: () => NOW,
    })
    expect(await missingMethod.execute({ action: 'merge', pullRequest: 5 }, EXEC)).toMatchObject({
      ok: false,
      reason: expect.stringContaining('unavailable or incompatible'),
    })

    const incompatibleUpdate = await approvedH1({
      mergeable: 'CONFLICTING',
      mergeGate: {
        authorize: () => Promise.resolve({ ok: true as const }),
        baseUpdate: () =>
          Promise.resolve({ ok: 'false', reason: 'incompatible' } as unknown as {
            readonly ok: true
            readonly head: string
            readonly transition: 'updated'
          }),
      },
    })
    const { acquireCheckoutLock } = await import('../src/host/state.ts')
    const lockGit = new Stub((command, args) =>
      command === 'git' && args[0] === 'rev-parse' ? ok('automation/impl/auth\n') : ok(),
    )
    await acquireCheckoutLock({
      root: incompatibleUpdate.root,
      job: 'monitor',
      runId: 'run-1',
      git: lockGit,
      ttlMs: 600_000,
      waitMs: 0,
      now: () => NOW,
    })
    const updateResult = (await incompatibleUpdate.tool.execute(
      { action: 'update', pullRequest: 5, runId: 'run-1' },
      EXEC,
    )) as { ok: boolean; reason?: string }
    expect(updateResult.ok).toBe(false)
    expect(updateResult.reason).toContain('incompatible base-update response')
    expect(incompatibleUpdate.git.calls.some((call) => call.args[0] === 'push')).toBe(false)
  })

  it('requires shared readiness for active H1 even with an earlier PASS', () => {
    const active = (overrides: Partial<MonitorEntry> = {}) =>
      plan({
        pullRequest: { ...entry().pullRequest, headRefName: 'automation/impl/auth' },
        monitor: { processedReviews: [5], failures: 0 },
        approval: { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT },
        integration: true,
        integrationStatus: ready,
        ...overrides,
      })
    expect(active()?.action).toBe('archive')
    const blocked = active({ integrationStatus: notReady })
    expect(blocked?.action).toBe('wait')
    expect(blocked?.reasons.join(' ')).toContain('delivered no head')
    expect(active({ integrationStatus: undefined })?.action).toBe('wait')
    expect(
      active({
        integrationStatus: {
          ...ready,
          state: 'review-required',
          conflictAt: { baseHead: NEXT, branchHead: HEAD },
        },
      })?.action,
    ).toBe('escalate')
    expect(
      active({
        pullRequest: {
          ...entry().pullRequest,
          headRefName: 'automation/impl/auth',
          headRefOid: NEXT,
        },
        localConflictResolution: 'resolved',
        localBranchHead: NEXT,
        presentation: { headSha: NEXT, presentedAt: PRESENTED_AT, commentId: 1 },
        reviews: [
          {
            id: 6,
            login: 'owner',
            state: 'APPROVED',
            commitId: NEXT,
            submittedAt: APPROVED_AT,
          },
        ],
        approval: { reviewId: 6, commitSha: NEXT, approvedAt: APPROVED_AT },
        monitor: { processedReviews: [5, 6], failures: 0 },
        integrationStatus: {
          ...ready,
          state: 'review-required',
          conflictAt: { baseHead: NEXT, branchHead: HEAD },
        },
      })?.action,
    ).toBe('review')
  })

  it('requires presentation, approval, and checks on a new head while preserving the PASS', () => {
    const active = (overrides: Partial<MonitorEntry> = {}) =>
      plan({
        pullRequest: {
          ...entry().pullRequest,
          headRefName: 'automation/impl/auth',
          headRefOid: NEXT,
        },
        monitor: { processedReviews: [5], failures: 0 },
        approval: { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT },
        integration: true,
        integrationStatus: ready,
        ...overrides,
      })
    expect(active({ checks: [] })?.action).toBe('wait')
    expect(active()?.action).toBe('present')
    expect(
      active({
        presentation: {
          headSha: NEXT,
          presentedAt: '2026-01-01T00:30:00.000Z',
          commentId: 2,
        },
        reviews: [
          ...entry().reviews,
          {
            id: 6,
            login: 'owner',
            state: 'APPROVED',
            commitId: NEXT,
            submittedAt: '2026-01-01T01:00:00.000Z',
          },
        ],
        approval: { reviewId: 6, commitSha: NEXT, approvedAt: APPROVED_AT },
        monitor: { processedReviews: [5, 6], failures: 0 },
      })?.action,
    ).toBe('archive')
    const successor = 'c'.repeat(40)
    const archived = (overrides: Partial<MonitorEntry> = {}) =>
      plan({
        pullRequest: {
          ...entry().pullRequest,
          headRefName: 'automation/impl/auth',
          headRefOid: successor,
        },
        presentation: {
          headSha: successor,
          presentedAt: '2026-01-01T00:30:00.000Z',
          commentId: 2,
        },
        reviews: [
          ...entry().reviews,
          {
            id: 6,
            login: 'owner',
            state: 'APPROVED',
            commitId: successor,
            submittedAt: '2026-01-01T01:00:00.000Z',
          },
        ],
        approval: { reviewId: 6, commitSha: successor, approvedAt: APPROVED_AT },
        monitor: {
          processedReviews: [5, 6],
          archive: {
            change: 'auth',
            pullRequest: 5,
            h1: HEAD,
            h2: NEXT,
            branchHead: successor,
            verified: true as const,
            archivedAt: '2026-01-01T00:30:00.000Z',
          },
        },
        integration: true,
        integrationStatus: ready,
        ...overrides,
      })
    // A base-merge successor is not the verified archive-only H2, so the old
    // H1 approval never authorizes it: the monitor restores and re-reviews it.
    expect(archived()?.action).toBe('unarchive')
    expect(archived({ receipt: 'mismatch' })?.action).toBe('unarchive')
    expect(
      archived({
        pullRequest: {
          ...entry().pullRequest,
          headRefName: 'automation/impl/auth',
          headRefOid: 'f'.repeat(40),
        },
      })?.action,
    ).toBe('unarchive')
  })

  it('ties a persisted conflict obligation to one escalation and preserves the branch head', async () => {
    const obligation = { baseHead: NEXT, branchHead: HEAD }
    const conflictStatus = {
      readiness: {
        ready: false,
        state: 'incomplete',
        detail: 'the recorded merge conflict has no completed resolution',
        remedy: 'resolve the conflict on the branch',
      },
      state: 'review-required' as const,
      conflictAt: obligation,
    }
    const remoteHead = HEAD
    const current = await approvedH1({
      mergeable: 'CONFLICTING',
      mergeGate: {
        authorize: () => Promise.resolve({ ok: true as const }),
        baseUpdate: () =>
          Promise.resolve({
            ok: false as const,
            reason: 'the automatic merge conflicts with the base',
            conflict: obligation,
          }),
      },
    })
    current.reviews.integrationStatus = () => Promise.resolve(ready)
    current.git.run = async (command, args) => {
      const stub = new Stub((cmd, argv) => {
        if (cmd === 'git' && argv[0] === 'worktree' && argv[1] === 'list') {
          return worktreeListing(current.root)
        }
        if (cmd === 'git' && argv[0] === 'rev-parse' && argv[1] === '--abbrev-ref') {
          return ok('automation/impl/auth\n')
        }
        if (cmd === 'git' && argv[0] === 'rev-parse') return ok(`${remoteHead}\n`)
        if (cmd === 'git' && argv[0] === 'remote' && argv[1] === 'get-url') {
          return ok('https://github.com/owner/repo.git\n')
        }
        return ok()
      })
      const result = await stub.run(command, args)
      current.git.calls.push(...stub.calls)
      return result
    }
    const { acquireCheckoutLock } = await import('../src/host/state.ts')
    const lockGit = new Stub((command, args) =>
      command === 'git' && args[0] === 'rev-parse' ? ok('automation/impl/auth\n') : ok(),
    )
    await acquireCheckoutLock({
      root: current.root,
      job: 'monitor',
      runId: 'run-1',
      git: lockGit,
      ttlMs: 600_000,
      waitMs: 0,
      now: () => NOW,
    })
    const conflict = (await current.tool.execute(
      { action: 'update', pullRequest: 5, runId: 'run-1' },
      EXEC,
    )) as { ok: boolean; conflict?: boolean; obligation?: unknown }
    expect(conflict).toMatchObject({ ok: false, conflict: true, obligation })
    expect(current.git.calls.some((call) => call.args[0] === 'push')).toBe(false)
    expect(remoteHead).toBe(HEAD)

    current.reviews.integrationStatus = () => Promise.resolve(conflictStatus)
    const escalated = (await current.tool.execute(
      { action: 'escalate', pullRequest: 5 },
      EXEC,
    )) as { escalated: boolean }
    expect(escalated.escalated).toBe(true)
    expect(current.api.calls.filter((call) => call.method === 'POST')).toHaveLength(1)
    expect(
      (await current.tool.execute({ action: 'scan' }, EXEC)) as {
        decisions: Array<{ action: string }>
      },
    ).toMatchObject({ decisions: [{ action: 'wait' }] })
    const again = (await current.tool.execute({ action: 'escalate', pullRequest: 5 }, EXEC)) as {
      escalated: boolean
    }
    expect(again.escalated).toBe(false)
    const restarted = buildMonitorTool({
      resolveRoot: () => current.root,
      gh: current.gh,
      git: current.git,
      token: () => Promise.resolve('app-token'),
      api: current.api,
      receipts: () => current.receipts,
      reviews: () => current.reviews,
      mergeGate: () => ({
        authorize: () => Promise.resolve({ ok: true as const }),
        baseUpdate: () =>
          Promise.resolve({ ok: true as const, head: HEAD, transition: 'no-op' as const }),
      }),
      readConfig: () => ({
        ...parseBacklogConfig(undefined, current.root),
        repository: 'owner/repo',
      }),
      now: () => NOW,
    })
    expect(
      (await restarted.execute({ action: 'scan' }, EXEC)) as {
        decisions: Array<{ action: string }>
      },
    ).toMatchObject({ decisions: [{ action: 'wait' }] })
    expect(await restarted.execute({ action: 'escalate', pullRequest: 5 }, EXEC)).toMatchObject({
      escalated: false,
    })
    expect(current.api.calls.filter((call) => call.method === 'POST')).toHaveLength(1)
    expect(remoteHead).toBe(HEAD)
  })

  it('pushes a completed local resolution after a no-op base update and keeps the obligation', async () => {
    const resolution = 'c'.repeat(40)
    const conflictStatus = {
      readiness: {
        ready: false,
        state: 'incomplete',
        detail: 'task review for "auth#1" is live',
        remedy: 'wait for the task review to settle',
      },
      state: 'review-required' as const,
      conflictAt: { baseHead: NEXT, branchHead: HEAD },
    }
    const current = await approvedH1({
      mergeable: 'CONFLICTING',
      mergeGate: {
        authorize: () => Promise.resolve({ ok: true as const }),
        baseUpdate: () =>
          Promise.resolve({ ok: true as const, head: resolution, transition: 'no-op' as const }),
      },
    })
    current.reviews.integrationStatus = () => Promise.resolve(conflictStatus)
    await writeMonitorRecord(current.root, 5, {
      processedReviews: [5],
      escalatedAt: new Date(NOW - 60_000).toISOString(),
    })
    current.git.run = async (command, args) => {
      const stub = new Stub((cmd, argv) => {
        if (cmd === 'git' && argv[0] === 'worktree' && argv[1] === 'list') {
          return worktreeListing(current.root)
        }
        if (cmd === 'git' && argv[0] === 'rev-parse' && argv[1] === '--abbrev-ref') {
          return ok('automation/impl/auth\n')
        }
        if (cmd === 'git' && argv[0] === 'rev-parse') return ok(`${resolution}\n`)
        if (cmd === 'git' && argv[0] === 'merge-base') return ok()
        if (cmd === 'git' && argv[0] === 'remote' && argv[1] === 'get-url') {
          return ok('https://github.com/owner/repo.git\n')
        }
        return ok()
      })
      const result = await stub.run(command, args)
      current.git.calls.push(...stub.calls)
      return result
    }
    const { acquireCheckoutLock } = await import('../src/host/state.ts')
    const lockGit = new Stub((command, args) =>
      command === 'git' && args[0] === 'rev-parse' ? ok('automation/impl/auth\n') : ok(),
    )
    await acquireCheckoutLock({
      root: current.root,
      job: 'monitor',
      runId: 'run-1',
      git: lockGit,
      ttlMs: 600_000,
      waitMs: 0,
      now: () => NOW,
    })
    const planned = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(planned.decisions[0]?.action).toBe('update')
    const result = (await current.tool.execute(
      { action: 'update', pullRequest: 5, runId: 'run-1' },
      EXEC,
    )) as { ok: boolean; head?: string; unchanged?: boolean; revalidate?: unknown }
    expect(result).toMatchObject({ ok: true, head: resolution })
    expect(result.revalidate).toBeUndefined()
    expect(result.unchanged).not.toBe(true)
    const push = current.git.calls.find((call) => call.args[0] === 'push')
    expect(push).toBeDefined()
    expect(push?.args.join(' ')).not.toContain('--force')
    current.reviews.integrationStatus = () =>
      Promise.resolve({
        readiness: { ready: true, state: 'ready', detail: '', remedy: '' },
        state: 'review-required' as const,
        conflictAt: { baseHead: NEXT, branchHead: HEAD },
      })
    const unblocked = (await current.tool.execute(
      { action: 'update', pullRequest: 5, runId: 'run-1' },
      EXEC,
    )) as { ok: boolean; head?: string; revalidate?: unknown }
    expect(unblocked).toMatchObject({
      ok: true,
      head: resolution,
      revalidate: { change: 'auth', definition: 'integration-review' },
    })
  })

  it('refuses an archive merge without a distinct H1 successor or confirmed legacy H1 approval', async () => {
    const same = await harness()
    await writePresentation(same.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await writeApproval(same.root, 5, { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT })
    await writeMonitorRecord(same.root, 5, {
      processedReviews: [5],
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: HEAD,
        h2: HEAD,
        verified: true as const,
        archivedAt: APPROVED_AT,
      },
    })
    const sameScan = (await same.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(sameScan.decisions[0]?.action).toBe('wait')
    expect(await same.tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)).toMatchObject({
      ok: false,
    })
    expect(same.gh.calls.some((call) => call.args[0] === 'pr' && call.args[1] === 'merge')).toBe(
      false,
    )

    const legacy = await harness({
      headRefOid: NEXT,
      reviews: [
        {
          id: 6,
          user: { login: 'owner' },
          state: 'APPROVED',
          commit_id: NEXT,
          submitted_at: '2026-01-01T02:00:00.000Z',
        },
      ],
    })
    await writePresentation(legacy.root, 5, {
      headSha: NEXT,
      presentedAt: '2026-01-01T01:30:00.000Z',
      commentId: 1,
    })
    await writeApproval(legacy.root, 5, {
      reviewId: 6,
      commitSha: NEXT,
      approvedAt: '2026-01-01T02:00:00.000Z',
    })
    await writeMonitorRecord(legacy.root, 5, {
      processedReviews: [6],
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: HEAD,
        h2: NEXT,
        archivedAt: '2026-01-01T01:45:00.000Z',
      },
    })
    addArchiveProof(legacy.git, HEAD, NEXT)
    const legacyScan = (await legacy.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string; reasons: string[] }>
    }
    expect(legacyScan.decisions[0]?.action).toBe('wait')
    expect(legacyScan.decisions[0]?.reasons.join(' ')).toMatch(/H1 approval/u)
    expect(await legacy.tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)).toMatchObject({
      ok: false,
    })
    expect(legacy.gh.calls.some((call) => call.args[0] === 'pr' && call.args[1] === 'merge')).toBe(
      false,
    )
  })

  it('restores the active change after a base update or local implementation commit on an archived head', async () => {
    const H3 = 'c'.repeat(40)
    let localHead = NEXT
    let baseCalls = 0
    let failPush = true
    const current = await harness({
      headRefOid: NEXT,
      mergeable: 'CONFLICTING',
      reviews: [
        {
          id: 6,
          user: { login: 'owner' },
          state: 'APPROVED',
          commit_id: NEXT,
          submitted_at: '2026-01-01T02:00:00.000Z',
        },
      ],
      mergeGate: {
        authorize: () => Promise.resolve({ ok: true as const }),
        baseUpdate: () => {
          baseCalls += 1
          if (baseCalls === 1) {
            localHead = H3
            return Promise.resolve({ ok: true as const, head: H3, transition: 'updated' as const })
          }
          return Promise.resolve({ ok: true as const, head: H3, transition: 'no-op' as const })
        },
      },
    })
    await writePresentation(current.root, 5, {
      headSha: NEXT,
      presentedAt: '2026-01-01T01:30:00.000Z',
      commentId: 1,
    })
    await writeApproval(current.root, 5, {
      reviewId: 6,
      commitSha: NEXT,
      approvedAt: '2026-01-01T02:00:00.000Z',
    })
    await writeMonitorRecord(current.root, 5, {
      processedReviews: [6],
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: HEAD,
        h2: NEXT,
        verified: true as const,
        archivedAt: '2026-01-01T01:45:00.000Z',
      },
    })
    current.git.run = async (command, args) => {
      const stub = new Stub((cmd, argv) => {
        if (cmd === 'git' && argv[0] === 'worktree' && argv[1] === 'list') {
          return worktreeListing(current.root)
        }
        if (cmd === 'git' && argv[0] === 'remote' && argv[1] === 'get-url') {
          return ok('https://github.com/owner/repo.git\n')
        }
        if (cmd === 'git' && argv[0] === 'rev-parse' && argv[1] === '--abbrev-ref') {
          return ok('automation/impl/auth\n')
        }
        if (cmd === 'git' && argv[0] === 'rev-parse') return ok(`${localHead}\n`)
        if (cmd === 'git' && argv[0] === 'merge-base') return ok()
        if (cmd === 'git' && argv[0] === 'push') {
          if (failPush) {
            failPush = false
            return { exitCode: 1, stdout: '', stderr: 'network lost' }
          }
          return ok()
        }
        return ok()
      })
      const result = await stub.run(command, args)
      current.git.calls.push(...stub.calls)
      return result
    }
    const { acquireCheckoutLock } = await import('../src/host/state.ts')
    const lockGit = new Stub((command, args) =>
      command === 'git' && args[0] === 'rev-parse' ? ok('automation/impl/auth\n') : ok(),
    )
    await acquireCheckoutLock({
      root: current.root,
      job: 'monitor',
      runId: 'run-1',
      git: lockGit,
      ttlMs: 600_000,
      waitMs: 0,
      now: () => NOW,
    })
    const failedPush = (await current.tool.execute(
      { action: 'update', pullRequest: 5, runId: 'run-1' },
      EXEC,
    )) as { ok: boolean; reason?: string }
    expect(failedPush).toMatchObject({ ok: false })
    expect(failedPush.reason).toMatch(/could not be pushed/u)
    const afterFailure = await readMonitorRecord(current.root, 5)
    expect(afterFailure?.archive?.branchHead).toBeUndefined()
    // A local head that moved past H2 is restored, never pushed as an update.
    const refusedRetry = (await current.tool.execute(
      { action: 'update', pullRequest: 5, runId: 'run-1' },
      EXEC,
    )) as { ok: boolean; reason?: string }
    expect(refusedRetry).toMatchObject({ ok: false })
    expect(refusedRetry.reason).toContain('unarchive')
    const nextScan = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(nextScan.decisions[0]?.action).toBe('unarchive')

    const localCommit = 'e'.repeat(40)
    const headHolder = { value: NEXT }
    const rejected = await harness({
      headHolder,
      mergeable: 'CONFLICTING',
      reviews: [
        {
          id: 6,
          user: { login: 'owner' },
          state: 'APPROVED',
          commit_id: NEXT,
          submitted_at: '2026-01-01T02:00:00.000Z',
        },
      ],
      mergeGate: {
        authorize: () => Promise.resolve({ ok: true as const }),
        baseUpdate: () => {
          localHead = H3
          return Promise.resolve({ ok: true as const, head: H3, transition: 'updated' as const })
        },
      },
    })
    localHead = localCommit
    await writePresentation(rejected.root, 5, {
      headSha: NEXT,
      presentedAt: '2026-01-01T01:30:00.000Z',
      commentId: 1,
    })
    await writeApproval(rejected.root, 5, {
      reviewId: 6,
      commitSha: NEXT,
      approvedAt: '2026-01-01T02:00:00.000Z',
    })
    await writeMonitorRecord(rejected.root, 5, {
      processedReviews: [6],
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: HEAD,
        h2: NEXT,
        verified: true as const,
        archivedAt: '2026-01-01T01:45:00.000Z',
      },
    })
    rejected.git.run = async (command, args) => {
      const stub = new Stub((cmd, argv) => {
        if (cmd === 'git' && argv[0] === 'worktree' && argv[1] === 'list') {
          return worktreeListing(rejected.root)
        }
        if (cmd === 'git' && argv[0] === 'remote' && argv[1] === 'get-url') {
          return ok('https://github.com/owner/repo.git\n')
        }
        if (cmd === 'git' && argv[0] === 'rev-parse' && argv[1] === '--abbrev-ref') {
          return ok('automation/impl/auth\n')
        }
        if (cmd === 'git' && argv[0] === 'rev-parse') return ok(`${localHead}\n`)
        if (cmd === 'git' && argv[0] === 'merge-base') return ok()
        return ok()
      })
      const result = await stub.run(command, args)
      rejected.git.calls.push(...stub.calls)
      return result
    }
    await acquireCheckoutLock({
      root: rejected.root,
      job: 'monitor',
      runId: 'run-1',
      git: new Stub((command, args) =>
        command === 'git' && args[0] === 'rev-parse' ? ok('automation/impl/auth\n') : ok(),
      ),
      ttlMs: 600_000,
      waitMs: 0,
      now: () => NOW,
    })
    const rejectedScan = (await rejected.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(rejectedScan.decisions[0]?.action).toBe('unarchive')
    expect(await rejected.tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)).toMatchObject({
      ok: false,
    })
    expect(rejected.git.calls.some((call) => call.args[0] === 'push')).toBe(false)
  })

  it('handles a conflict before waiting for checks or remarks and waits without a confirmed resolution', () => {
    const obligation = { baseHead: NEXT, branchHead: HEAD }
    const conflictStatus = (ready: boolean) => ({
      readiness: {
        ready,
        state: ready ? 'ready' : 'incomplete',
        detail: '',
        remedy: '',
      },
      state: 'review-required' as const,
      conflictAt: obligation,
    })
    const published = plan({
      pullRequest: {
        ...entry().pullRequest,
        headRefName: 'automation/impl/auth',
        mergeable: 'CONFLICTING',
      },
      presentation: { headSha: BEFORE, presentedAt: PRESENTED_AT, commentId: 1 },
      checks: [],
      monitor: {
        processedReviews: [5],
        archive: {
          change: 'auth',
          pullRequest: 5,
          h1: BEFORE,
          h2: HEAD,
          verified: true as const,
          archivedAt: '2026-01-01T00:30:00.000Z',
        },
      },
      integration: true,
      integrationStatus: {
        readiness: { ready: true, state: 'ready', detail: '', remedy: '' },
        state: 'ready' as const,
      },
    })
    expect(published?.action).toBe('update')

    const comment = {
      id: 77,
      login: 'owner',
      createdAt: '2026-01-01T02:00:00.000Z',
      updatedAt: '2026-01-01T02:00:00.000Z',
      body: 'please fix this before merging',
    }
    const escalatedAt = new Date(NOW - 60_000).toISOString()
    for (const mergeable of ['CONFLICTING', 'UNKNOWN', 'MERGEABLE'] as const) {
      const active = {
        pullRequest: {
          ...entry().pullRequest,
          headRefName: 'automation/impl/auth',
          mergeable,
        },
        comments: [comment],
        presentation: { headSha: BEFORE, presentedAt: PRESENTED_AT, commentId: 1 },
        checks: [],
        integration: true,
      }
      const pending = plan({
        ...active,
        monitor: { processedReviews: [5] },
        integrationStatus: conflictStatus(false),
      })
      expect(pending?.action, mergeable).toBe('escalate')
      expect(pending?.remarksDeferred, mergeable).toBe(true)
      expect(pending?.remarks?.map((remark) => remark.id)).toEqual(['comment:77'])
      const waiting = plan({
        ...active,
        monitor: { processedReviews: [5], escalatedAt },
        integrationStatus: conflictStatus(false),
      })
      expect(waiting?.action, mergeable).toBe('wait')
      expect(waiting?.remarksDeferred, mergeable).toBe(true)
      expect(waiting?.remarks?.map((remark) => remark.id)).toEqual(['comment:77'])
      const ready = plan({
        ...active,
        monitor: { processedReviews: [5], escalatedAt },
        integrationStatus: conflictStatus(true),
        localConflictResolution: 'resolved',
      })
      expect(ready?.action, mergeable).toBe('update')
      expect(ready?.remarks?.map((remark) => remark.id)).toEqual(['comment:77'])
    }
  })

  it('escalates an archived conflict once, restores it, and keeps the saved-pair escalation after push', () => {
    const obligation = { baseHead: NEXT, branchHead: HEAD }
    const resolution = 'c'.repeat(40)
    const resolvedHead = 'd'.repeat(40)
    const status = {
      readiness: { ready: false, state: 'incomplete' as const, detail: '', remedy: '' },
      state: 'review-required' as const,
      conflictAt: obligation,
    }
    const archive = {
      change: 'auth',
      pullRequest: 5,
      h1: BEFORE,
      h2: HEAD,
      verified: true as const,
      archivedAt: '2026-01-01T00:30:00.000Z',
    }
    const archivedConflict = plan({
      pullRequest: {
        ...entry().pullRequest,
        headRefName: 'automation/impl/auth',
        headRefOid: HEAD,
        baseRefOid: NEXT,
        mergeable: 'CONFLICTING',
      },
      presentation: { headSha: HEAD, presentedAt: PRESENTED_AT, commentId: 1 },
      approval: { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT },
      monitor: { processedReviews: [5], archive },
      integration: false,
      integrationStatus: status,
      localConflictResolution: 'unresolved',
      localBranchHead: HEAD,
    })
    expect(archivedConflict?.action).toBe('escalate')
    expect(archivedConflict?.remarksDeferred).toBe(true)
    expect(archivedConflict?.escalation).toEqual(obligation)
    const restoredDecision = plan({
      pullRequest: {
        ...entry().pullRequest,
        headRefName: 'automation/impl/auth',
        headRefOid: HEAD,
        baseRefOid: NEXT,
        mergeable: 'CONFLICTING',
      },
      presentation: { headSha: HEAD, presentedAt: PRESENTED_AT, commentId: 1 },
      approval: { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT },
      monitor: { processedReviews: [5], archive, conflictEscalation: obligation },
      integration: false,
      integrationStatus: status,
      localConflictResolution: 'unresolved',
      localBranchHead: HEAD,
    })
    expect(restoredDecision?.action).toBe('unarchive')

    const restored = {
      pullRequest: {
        ...entry().pullRequest,
        headRefName: 'automation/impl/auth',
        headRefOid: resolution,
        baseRefOid: NEXT,
        mergeable: 'CONFLICTING',
      },
      presentation: { headSha: HEAD, presentedAt: PRESENTED_AT, commentId: 1 },
      checks: [],
      integration: false,
      integrationStatus: status,
      localConflictResolution: 'unresolved' as const,
      localBranchHead: resolution,
    }
    const unresolved = plan({ ...restored, monitor: { processedReviews: [5] } })
    expect(unresolved?.action).toBe('escalate')
    expect(unresolved?.remarksDeferred).toBe(true)
    expect(unresolved?.escalation).toEqual(obligation)
    const waiting = plan({
      ...restored,
      monitor: { processedReviews: [5], conflictEscalation: obligation },
    })
    expect(waiting?.action).toBe('wait')
    expect(waiting?.remarksDeferred).toBe(true)
    const reviewed = plan({
      pullRequest: {
        ...entry().pullRequest,
        headRefName: 'automation/impl/auth',
        headRefOid: resolvedHead,
        baseRefOid: NEXT,
        mergeable: 'MERGEABLE',
      },
      presentation: { headSha: resolvedHead, presentedAt: PRESENTED_AT, commentId: 1 },
      reviews: [
        {
          id: 6,
          login: 'owner',
          state: 'APPROVED',
          commitId: resolvedHead,
          submittedAt: APPROVED_AT,
        },
      ],
      approval: { reviewId: 6, commitSha: resolvedHead, approvedAt: APPROVED_AT },
      monitor: { processedReviews: [5, 6], conflictEscalation: obligation },
      integration: false,
      integrationStatus: {
        readiness: { ready: true, state: 'ready', detail: '', remedy: '' },
        state: 'review-required',
        conflictAt: obligation,
      },
      localConflictResolution: 'resolved',
      localBranchHead: resolvedHead,
    })
    expect(reviewed?.action).toBe('review')
  })

  it('launches a managed update for a new conflicting base after a published resolution', () => {
    const obligation = { baseHead: NEXT, branchHead: HEAD }
    const resolution = 'c'.repeat(40)
    const advancedBase = 'd'.repeat(40)
    const status = {
      readiness: { ready: true, state: 'ready' as const, detail: '', remedy: '' },
      state: 'review-required' as const,
      conflictAt: obligation,
    }
    const implementation = {
      ...entry().pullRequest,
      headRefName: 'automation/impl/auth',
      headRefOid: resolution,
      baseRefOid: NEXT,
      mergeable: 'CONFLICTING',
    }
    const oldPair = plan({
      pullRequest: implementation,
      presentation: { headSha: resolution, presentedAt: PRESENTED_AT, commentId: 1 },
      reviews: [
        {
          id: 6,
          login: 'owner',
          state: 'APPROVED',
          commitId: resolution,
          submittedAt: APPROVED_AT,
        },
      ],
      approval: { reviewId: 6, commitSha: resolution, approvedAt: APPROVED_AT },
      monitor: { processedReviews: [5, 6] },
      integration: false,
      integrationStatus: status,
      localConflictResolution: 'resolved',
      localBranchHead: resolution,
    })
    expect(oldPair?.action).toBe('review')

    const comment = {
      id: 77,
      login: 'owner',
      createdAt: '2026-01-01T02:00:00.000Z',
      updatedAt: '2026-01-01T02:00:00.000Z',
      body: 'please fix this before merging',
    }
    const newBaseConflict = {
      pullRequest: {
        ...implementation,
        baseRefOid: advancedBase,
        mergeable: 'CONFLICTING' as const,
      },
      presentation: { headSha: HEAD, presentedAt: PRESENTED_AT, commentId: 1 },
      comments: [comment],
      checks: [],
      integration: false,
      integrationStatus: status,
      localConflictResolution: 'resolved' as const,
      localBranchHead: resolution,
    }
    const pending = plan({ ...newBaseConflict, monitor: { processedReviews: [5] } })
    expect(pending?.action).toBe('update')
    expect(pending?.remarksDeferred).toBe(true)
    expect(pending?.remarks?.map((remark) => remark.id)).toEqual(['comment:77'])
    const approved = plan({
      ...newBaseConflict,
      presentation: { headSha: resolution, presentedAt: PRESENTED_AT, commentId: 1 },
      reviews: [
        {
          id: 6,
          login: 'owner',
          state: 'APPROVED',
          commitId: resolution,
          submittedAt: APPROVED_AT,
        },
      ],
      approval: { reviewId: 6, commitSha: resolution, approvedAt: APPROVED_AT },
      checks: greenChecks(),
      receipt: 'match',
      monitor: { processedReviews: [5, 6] },
    })
    expect(approved?.action).toBe('update')
  })

  it('commits a prepared archive after the active change directory moved', async () => {
    const current = await harness({ headRefOid: HEAD })
    await writePresentation(current.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await writeApproval(current.root, 5, { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT })
    await writeMonitorRecord(current.root, 5, { processedReviews: [5] })
    await mkdir(join(current.root, '.dsh', 'backlog', 'archives'), { recursive: true })
    await writeFile(
      join(current.root, '.dsh', 'backlog', 'archives', '5.json'),
      `${JSON.stringify({
        change: 'auth',
        pullRequest: 5,
        h1: HEAD,
        reviewId: 5,
        digest: 'a'.repeat(64),
        preparedAt: new Date(APPROVED_AT).toISOString(),
      })}\n`,
      'utf8',
    )
    const workspace = workspaceOf(current.root)
    await mkdir(join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth'), {
      recursive: true,
    })
    await writeFile(
      join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth', 'proposal.md'),
      'Fixes #7\n',
      'utf8',
    )
    current.reviews.integrationPass = () => Promise.resolve(true)
    current.reviews.integrationStatus = () =>
      Promise.resolve({
        readiness: {
          ready: false,
          state: 'incomplete',
          detail: 'change "auth" is not active in this worktree',
          remedy: 'restore the active change plan',
        },
        state: 'ready' as const,
      })
    const H2 = 'd'.repeat(40)
    let head = HEAD
    const git = new Stub((command, args) => {
      if (command !== 'git') return ok()
      if (args[0] === 'worktree' && args[1] === 'list') return worktreeListing(current.root)
      if (args[0] === 'remote' && args[1] === 'get-url') {
        return ok('https://github.com/owner/repo.git\n')
      }
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok('automation/impl/auth\n')
      }
      if (args[0] === 'rev-parse') return ok(`${head}\n`)
      if (args[0] === 'ls-tree') {
        const revision = args[4]
        const prefix = args[6] ?? ''
        if (revision === HEAD && prefix === 'openspec/changes/auth') {
          return ok('openspec/changes/auth/proposal.md\0')
        }
        return ok('')
      }
      if (args[0] === 'show') {
        if (args[1] === `${HEAD}:openspec/changes/auth/proposal.md`) return ok('Fixes #7\n')
        return ok('')
      }
      if (args[0] === 'status') {
        return ok(
          ' D openspec/changes/auth/proposal.md\n?? openspec/changes/archive/2026-01-01-auth/proposal.md\n',
        )
      }
      if (args[0] === 'add') return ok()
      if (args[0] === 'commit') {
        head = H2
        return ok()
      }
      if (args[0] === 'rev-list') return ok(`${H2} ${HEAD}\n`)
      if (args[0] === 'push') return ok()
      if (args[0] === 'ls-remote') {
        return ok(`${head}\trefs/heads/automation/impl/auth\n`)
      }
      return ok()
    })
    const gh = new Stub((command, args) => {
      if (command !== 'gh') return ok('[]')
      if (args[0] === 'pr' && args[1] === 'list') {
        return ok(
          JSON.stringify([
            {
              number: 5,
              headRefName: 'automation/impl/auth',
              headRefOid: HEAD,
              baseRefName: 'main',
              author: { login: IDENTITY.appLogin },
              headRepositoryOwner: { login: 'owner' },
              mergeable: 'MERGEABLE',
            },
          ]),
        )
      }
      if (args[0] === 'pr' && args[1] === 'view') {
        return ok(
          JSON.stringify({
            headRefName: 'automation/impl/auth',
            headRefOid: HEAD,
            baseRefName: 'main',
            state: 'OPEN',
            author: { login: IDENTITY.appLogin, id: IDENTITY.appAccountId, type: 'Bot' },
            headRepository: { nameWithOwner: 'owner/repo' },
            headRepositoryOwner: { login: 'owner' },
            statusCheckRollup: [
              { __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' },
            ],
            reviews: [
              {
                id: 5,
                author: { login: 'owner' },
                state: 'APPROVED',
                commit: { oid: HEAD },
                submittedAt: APPROVED_AT,
              },
            ],
          }),
        )
      }
      if (args[0] === 'api') return ok('[]')
      return ok('')
    })
    const { acquireCheckoutLock } = await import('../src/host/state.ts')
    await acquireCheckoutLock({
      root: current.root,
      job: 'monitor',
      runId: 'run-1',
      git: new Stub((command, args) =>
        command === 'git' && args[0] === 'rev-parse' ? ok('automation/impl/auth\n') : ok(),
      ),
      ttlMs: 600_000,
      waitMs: 0,
      now: () => NOW,
    })
    const tool = buildMonitorTool({
      resolveRoot: () => current.root,
      gh,
      git,
      token: () => Promise.resolve('app-token'),
      api: current.api,
      receipts: () => current.receipts,
      reviews: () => current.reviews,
      readConfig: () => ({
        ...parseBacklogConfig(undefined, current.root),
        repository: 'owner/repo',
      }),
      now: () => NOW,
    })
    const committed = (await tool.execute(
      { action: 'commit-archive', pullRequest: 5, runId: 'run-1', h1: HEAD },
      EXEC,
    )) as { ok: boolean; h2?: string; reason?: string }
    expect(committed).toMatchObject({ ok: true, h2: H2 })
    expect((await readMonitorRecord(current.root, 5))?.archive).toMatchObject({
      h1: HEAD,
      h2: H2,
    })
  })

  it('updates a conflicting proposal without the implementation merge gate service', async () => {
    const current = await harness({
      headRefName: 'automation/change/auth',
      mergeable: 'CONFLICTING',
    })
    await writePresentation(current.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    let head = HEAD
    const git = new Stub((command, args) => {
      if (command !== 'git') return ok()
      if (args[0] === 'worktree' && args[1] === 'list') return worktreeListing(current.root)
      if (args[0] === 'remote' && args[1] === 'get-url') {
        return ok('https://github.com/owner/repo.git\n')
      }
      if (args[0] === 'fetch') return ok()
      if (args[0] === 'switch') return ok()
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok('automation/change/auth\n')
      }
      if (args[0] === 'rev-parse') return ok(`${head}\n`)
      if (args[0] === 'merge') {
        head = NEXT
        return ok()
      }
      if (args[0] === 'push') return ok()
      return ok()
    })
    const { acquireCheckoutLock } = await import('../src/host/state.ts')
    await acquireCheckoutLock({
      root: current.root,
      job: 'monitor',
      runId: 'run-1',
      git: new Stub((command, args) =>
        command === 'git' && args[0] === 'rev-parse' ? ok('automation/change/auth\n') : ok(),
      ),
      ttlMs: 600_000,
      waitMs: 0,
      now: () => NOW,
    })
    const tool = buildMonitorTool({
      resolveRoot: () => current.root,
      gh: current.gh,
      git,
      token: () => Promise.resolve('app-token'),
      api: current.api,
      receipts: () => current.receipts,
      reviews: () => current.reviews,
      readConfig: () => ({
        ...parseBacklogConfig(undefined, current.root),
        repository: 'owner/repo',
      }),
      now: () => NOW,
    })
    const updated = (await tool.execute(
      { action: 'update', pullRequest: 5, runId: 'run-1' },
      EXEC,
    )) as { ok: boolean; head?: string }
    expect(updated).toMatchObject({ ok: true, head: NEXT })
    expect(git.calls.some((call) => call.args[0] === 'merge')).toBe(true)
    expect(git.calls.some((call) => call.args[0] === 'push')).toBe(true)
  })

  it('scans remaining changes when one implementation worktree is foreign or missing', async () => {
    const current = await harness()
    const originalGhRun = current.gh.run.bind(current.gh)
    const pull = (
      number: number,
      branch: string,
      author: Record<string, unknown>,
    ): Record<string, unknown> => ({
      number,
      headRefName: branch,
      headRefOid: HEAD,
      baseRefName: 'main',
      author,
      headRepositoryOwner: { login: 'owner' },
      headRepository: { nameWithOwner: 'owner/repo' },
      baseRepository: { nameWithOwner: 'owner/repo' },
      mergeable: 'MERGEABLE',
      body: 'Refs #7\n',
    })
    const appAuthor = {
      login: IDENTITY.appLogin,
      id: IDENTITY.appAccountId,
      type: 'Bot',
    }
    current.gh.run = async (command, args) => {
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') {
        return ok(
          JSON.stringify([
            pull(5, 'automation/impl/auth', appAuthor),
            pull(6, 'automation/impl/beta', { login: 'stranger', id: 900, type: 'User' }),
            pull(7, 'automation/impl/gamma', appAuthor),
          ]),
        )
      }
      return await originalGhRun(command, args)
    }
    const scanned = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ number: number; action: string; reasons: string[] }>
    }
    expect(scanned.decisions.map((decision) => decision.number)).toEqual([5, 6, 7])
    expect(scanned.decisions.find((decision) => decision.number === 5)?.action).not.toBe('ignore')
    expect(scanned.decisions.find((decision) => decision.number === 6)?.action).toBe('ignore')
    const gamma = scanned.decisions.find((decision) => decision.number === 7)
    expect(gamma?.action).toBe('wait')
    expect(gamma?.reasons.join(' ')).toMatch(/no dedicated implementation worktree/u)
  })

  it('refuses an incompatible readiness response instead of starting the integration review', async () => {
    const current = await approvedH1()
    current.reviews.integrationPass = () => Promise.resolve(false)
    current.reviews.integrationStatus = () =>
      Promise.resolve({
        readiness: { ready: 'false', state: 'incomplete', detail: '', remedy: '' },
        state: 'incomplete',
      } as never)
    const first = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string; reasons: string[] }>
    }
    expect(first.decisions[0]?.action).toBe('wait')
    expect(first.decisions[0]?.reasons.join(' ')).toMatch(/incompatible/u)
    expect(await current.tool.execute({ action: 'review', pullRequest: 5 }, EXEC)).toMatchObject({
      ok: false,
    })
    current.reviews.integrationStatus = () =>
      Promise.resolve({
        readiness: { ready: true, state: 'ready', detail: '', remedy: '' },
        state: 'ready' as const,
      })
    current.reviews.integrationPass = () => Promise.resolve('false' as unknown as boolean)
    const second = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string; reasons: string[] }>
    }
    expect(second.decisions[0]?.action).toBe('wait')
    expect(second.decisions[0]?.reasons.join(' ')).toMatch(/integrationPass.*boolean/u)
    expect(await current.tool.execute({ action: 'review', pullRequest: 5 }, EXEC)).toMatchObject({
      ok: false,
    })
  })

  it('rejects a contradictory readiness state before scan or review can start', async () => {
    const current = await approvedH1()
    current.reviews.integrationPass = () => Promise.resolve(false)
    current.reviews.integrationStatus = () =>
      Promise.resolve({
        readiness: {
          ready: true,
          state: 'incomplete',
          detail: 'task is live',
          remedy: 'wait',
        },
        state: 'ready' as const,
      })
    const scanned = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string; reasons: string[] }>
    }
    expect(scanned.decisions[0]?.action).toBe('wait')
    expect(scanned.decisions[0]?.reasons.join(' ')).toMatch(
      /incompatible.*readiness\.ready is true only when readiness\.state is "ready"/u,
    )
    const reviewed = (await current.tool.execute(
      { action: 'review', pullRequest: 5 },
      EXEC,
    )) as Record<string, unknown>
    expect(reviewed.ok).toBe(false)
    expect(reviewed.reviewStart).toBeUndefined()
  })

  it('never accepts the legacy branchHead as an archive merge candidate', async () => {
    const H1 = BEFORE
    const H2 = HEAD
    const H3 = 'c'.repeat(40)
    let authorized = 0
    const current = await approvedArchiveH1({
      headRefOid: H3,
      mergeGate: {
        authorize: () => {
          authorized += 1
          return Promise.resolve({ ok: true as const })
        },
        baseUpdate: () =>
          Promise.resolve({ ok: true as const, head: H3, transition: 'no-op' as const }),
      },
    })
    await writeMonitorRecord(current.root, 5, {
      processedReviews: [5],
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: H1,
        h2: H2,
        branchHead: H3,
        verified: true as const,
        archivedAt: APPROVED_AT,
      },
    })
    const scanned = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string; reasons: string[] }>
    }
    expect(scanned.decisions[0]?.action).toBe('unarchive')
    const merged = (await current.tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)) as {
      ok: boolean
    }
    expect(merged.ok).toBe(false)
    expect(authorized).toBe(0)
    expect(current.gh.calls.some((call) => call.args[0] === 'pr' && call.args[1] === 'merge')).toBe(
      false,
    )
  })

  it('restores an archived change when the local branch moved past H2 while the published head is still H2', async () => {
    const current = await approvedArchiveH1()
    await writeMonitorRecord(current.root, 5, {
      processedReviews: [5],
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: BEFORE,
        h2: HEAD,
        verified: true as const,
        archivedAt: APPROVED_AT,
      },
    })
    current.git.run = async (command, args) => {
      const stub = new Stub((cmd, argv) => {
        if (cmd === 'git' && argv[0] === 'worktree' && argv[1] === 'list') {
          return worktreeListing(current.root)
        }
        if (cmd === 'git' && argv[0] === 'remote' && argv[1] === 'get-url') {
          return ok('https://github.com/owner/repo.git\n')
        }
        if (cmd === 'git' && argv[0] === 'rev-parse' && argv[1] === '--abbrev-ref') {
          return ok('automation/impl/auth\n')
        }
        if (cmd === 'git' && argv[0] === 'rev-parse') return ok(`${NEXT}\n`)
        return ok()
      })
      const result = await stub.run(command, args)
      current.git.calls.push(...stub.calls)
      return result
    }
    const scanned = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(scanned.decisions[0]?.action).toBe('unarchive')
    expect(await current.tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)).toMatchObject({
      ok: false,
    })
    expect(current.gh.calls.some((call) => call.args[0] === 'pr' && call.args[1] === 'merge')).toBe(
      false,
    )
  })

  it('separates Git conflict resolution from active-plan readiness for archived and active changes', async () => {
    const archivedWorkspace = await readinessWorkspace({
      'openspec/changes/archive/2026-01-01-auth/proposal.md': 'Fixes #7\n',
    })
    const archivedReadiness = await evaluateIntegrationReadiness({
      workspace: archivedWorkspace,
      change: 'auth',
    })
    expect(archivedReadiness.ready).toBe(false)
    expect(archivedReadiness.detail).toContain('not active')
    const activeWorkspace = await readinessWorkspace({
      'openspec/changes/auth/proposal.md': 'Fixes #7\n',
      'openspec/changes/auth/tasks.md': '- [x] 1.1 Done\n',
    })
    const activeReadiness = await evaluateIntegrationReadiness({
      workspace: activeWorkspace,
      change: 'auth',
    })
    expect(activeReadiness.ready).toBe(false)
    const conflictAt = { baseHead: NEXT, branchHead: HEAD }
    const archived = plan({
      pullRequest: {
        ...entry().pullRequest,
        headRefName: 'automation/impl/auth',
        mergeable: 'CONFLICTING',
      },
      presentation: { headSha: HEAD, presentedAt: PRESENTED_AT, commentId: 1 },
      monitor: {
        processedReviews: [5],
        escalatedAt: new Date(NOW - 60_000).toISOString(),
        archive: {
          change: 'auth',
          pullRequest: 5,
          h1: BEFORE,
          h2: HEAD,
          verified: true as const,
          archivedAt: '2026-01-01T00:30:00.000Z',
        },
      },
      integration: false,
      integrationStatus: {
        readiness: archivedReadiness,
        state: 'review-required',
        conflictAt,
      },
      localConflictResolution: 'resolved',
    })
    expect(archived?.action).toBe('unarchive')
    const active = (resolution: 'resolved' | 'unresolved' | 'unverifiable') =>
      plan({
        pullRequest: {
          ...entry().pullRequest,
          headRefName: 'automation/impl/auth',
          mergeable: 'CONFLICTING',
        },
        integrationStatus: {
          readiness: activeReadiness,
          state: 'review-required',
          conflictAt,
        },
        localConflictResolution: resolution,
        monitor: {
          processedReviews: [5],
          escalatedAt: new Date(NOW - 60_000).toISOString(),
        },
      })
    expect(active('resolved')?.action).toBe('update')
    expect(active('unresolved')?.action).toBe('wait')
    expect(active('unverifiable')?.action).toBe('wait')
  })

  it('publishes a completed local resolution by ordinary push when active-plan readiness is incomplete', async () => {
    const activeWorkspace = await readinessWorkspace({
      'openspec/changes/auth/proposal.md': 'Fixes #7\n',
      'openspec/changes/auth/tasks.md': '- [x] 1.1 Done\n',
    })
    const activeReadiness = await evaluateIntegrationReadiness({
      workspace: activeWorkspace,
      change: 'auth',
    })
    expect(activeReadiness.ready).toBe(false)
    const resolution = 'c'.repeat(40)
    const conflictStatus = {
      readiness: activeReadiness,
      state: 'review-required' as const,
      conflictAt: { baseHead: NEXT, branchHead: HEAD },
    }
    const current = await approvedH1({
      mergeable: 'CONFLICTING',
      mergeGate: {
        authorize: () => Promise.resolve({ ok: true as const }),
        baseUpdate: () =>
          Promise.resolve({ ok: true as const, head: resolution, transition: 'no-op' as const }),
      },
    })
    current.reviews.integrationStatus = () => Promise.resolve(conflictStatus)
    await writeMonitorRecord(current.root, 5, {
      processedReviews: [5],
      escalatedAt: new Date(NOW - 60_000).toISOString(),
    })
    current.git.run = async (command, args) => {
      const stub = new Stub((cmd, argv) => {
        if (cmd === 'git' && argv[0] === 'worktree' && argv[1] === 'list') {
          return worktreeListing(current.root)
        }
        if (cmd === 'git' && argv[0] === 'remote' && argv[1] === 'get-url') {
          return ok('https://github.com/owner/repo.git\n')
        }
        if (cmd === 'git' && argv[0] === 'rev-parse' && argv[1] === '--abbrev-ref') {
          return ok('automation/impl/auth\n')
        }
        if (cmd === 'git' && argv[0] === 'rev-parse') return ok(`${resolution}\n`)
        if (cmd === 'git' && argv[0] === 'merge-base') return ok()
        if (cmd === 'git' && argv[0] === 'ls-files') return ok('')
        return ok()
      })
      const result = await stub.run(command, args)
      current.git.calls.push(...stub.calls)
      return result
    }
    const { acquireCheckoutLock } = await import('../src/host/state.ts')
    await acquireCheckoutLock({
      root: current.root,
      job: 'monitor',
      runId: 'run-1',
      git: new Stub((command, args) =>
        command === 'git' && args[0] === 'rev-parse' ? ok('automation/impl/auth\n') : ok(),
      ),
      ttlMs: 600_000,
      waitMs: 0,
      now: () => NOW,
    })
    const scanned = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(scanned.decisions[0]?.action).toBe('update')
    const updated = (await current.tool.execute(
      { action: 'update', pullRequest: 5, runId: 'run-1' },
      EXEC,
    )) as { ok: boolean; head?: string; revalidate?: unknown }
    expect(updated).toMatchObject({ ok: true, head: resolution })
    expect(updated.revalidate).toBeUndefined()
    const push = current.git.calls.find((call) => call.args[0] === 'push')
    expect(push).toBeDefined()
    expect(push?.args.join(' ')).not.toContain('--force')
  })

  it('restores an archived change with a completed local resolution while active-plan readiness is incomplete', async () => {
    const archivedWorkspace = await readinessWorkspace({
      'openspec/changes/archive/2026-01-01-auth/proposal.md': 'Fixes #7\n',
    })
    const archivedReadiness = await evaluateIntegrationReadiness({
      workspace: archivedWorkspace,
      change: 'auth',
    })
    expect(archivedReadiness.ready).toBe(false)
    const resolution = 'c'.repeat(40)
    const current = await harness({ headRefOid: NEXT, mergeable: 'CONFLICTING' })
    await writePresentation(current.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await writeApproval(current.root, 5, {
      reviewId: 5,
      commitSha: HEAD,
      approvedAt: APPROVED_AT,
    })
    await writeMonitorRecord(current.root, 5, {
      processedReviews: [5],
      escalatedAt: new Date(NOW - 60_000).toISOString(),
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: HEAD,
        h2: NEXT,
        verified: true as const,
        archivedAt: '2026-01-01T00:30:00.000Z',
      },
    })
    current.reviews.integrationStatus = () =>
      Promise.resolve({
        readiness: archivedReadiness,
        state: 'review-required' as const,
        conflictAt: { baseHead: 'b'.repeat(40), branchHead: NEXT },
      })
    current.git.run = async (command, args) => {
      const stub = new Stub((cmd, argv) => {
        if (cmd === 'git' && argv[0] === 'worktree' && argv[1] === 'list') {
          return worktreeListing(current.root)
        }
        if (cmd === 'git' && argv[0] === 'remote' && argv[1] === 'get-url') {
          return ok('https://github.com/owner/repo.git\n')
        }
        if (cmd === 'git' && argv[0] === 'rev-parse' && argv[1] === '--abbrev-ref') {
          return ok('automation/impl/auth\n')
        }
        if (cmd === 'git' && argv[0] === 'rev-parse') return ok(`${resolution}\n`)
        if (cmd === 'git' && argv[0] === 'merge-base') return ok()
        if (cmd === 'git' && argv[0] === 'ls-files') return ok('')
        return ok()
      })
      const result = await stub.run(command, args)
      current.git.calls.push(...stub.calls)
      return result
    }
    const scanned = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(scanned.decisions[0]?.action).toBe('unarchive')
  })

  it('does not require a new integration review when a failed clean base update is pushed on retry', async () => {
    let localHead = HEAD
    let remoteHead = HEAD
    let baseUpdates = 0
    let pushes = 0
    const current = await approvedH1({
      mergeable: 'CONFLICTING',
      mergeGate: {
        authorize: () => Promise.resolve({ ok: true as const }),
        baseUpdate: () => {
          baseUpdates += 1
          if (baseUpdates === 1) {
            localHead = NEXT
            return Promise.resolve({
              ok: true as const,
              head: NEXT,
              transition: 'updated' as const,
            })
          }
          return Promise.resolve({
            ok: true as const,
            head: localHead,
            transition: 'no-op' as const,
          })
        },
      },
    })
    const originalGhRun = current.gh.run.bind(current.gh)
    current.gh.run = async (command, args) => {
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') {
        return ok(
          JSON.stringify([
            {
              number: 5,
              headRefName: 'automation/impl/auth',
              headRefOid: remoteHead,
              baseRefName: 'main',
              author: { login: IDENTITY.appLogin, id: IDENTITY.appAccountId, type: 'Bot' },
              headRepositoryOwner: { login: 'owner' },
              headRepository: { nameWithOwner: 'owner/repo' },
              baseRepository: { nameWithOwner: 'owner/repo' },
              mergeable: 'CONFLICTING',
              body: 'Refs #7\n',
            },
          ]),
        )
      }
      return await originalGhRun(command, args)
    }
    current.git.run = async (command, args) => {
      const stub = new Stub((cmd, argv) => {
        if (cmd === 'git' && argv[0] === 'worktree' && argv[1] === 'list') {
          return worktreeListing(current.root)
        }
        if (cmd === 'git' && argv[0] === 'remote' && argv[1] === 'get-url') {
          return ok('https://github.com/owner/repo.git\n')
        }
        if (cmd === 'git' && argv[0] === 'rev-parse' && argv[1] === '--abbrev-ref') {
          return ok('automation/impl/auth\n')
        }
        if (cmd === 'git' && argv[0] === 'rev-parse') return ok(`${localHead}\n`)
        if (cmd === 'git' && argv[0] === 'merge-base') return ok()
        if (cmd === 'git' && argv[0] === 'push') {
          pushes += 1
          if (pushes === 1) return { exitCode: 1, stdout: '', stderr: 'network lost' }
          remoteHead = localHead
          return ok()
        }
        return ok()
      })
      const result = await stub.run(command, args)
      current.git.calls.push(...stub.calls)
      return result
    }
    const { acquireCheckoutLock } = await import('../src/host/state.ts')
    await acquireCheckoutLock({
      root: current.root,
      job: 'monitor',
      runId: 'run-1',
      git: new Stub((command, args) =>
        command === 'git' && args[0] === 'rev-parse' ? ok('automation/impl/auth\n') : ok(),
      ),
      ttlMs: 600_000,
      waitMs: 0,
      now: () => NOW,
    })
    const first = (await current.tool.execute(
      { action: 'update', pullRequest: 5, runId: 'run-1' },
      EXEC,
    )) as { ok: boolean; reason?: string }
    expect(first.ok).toBe(false)
    expect(first.reason).toMatch(/could not be pushed/u)
    const retried = (await current.tool.execute(
      { action: 'update', pullRequest: 5, runId: 'run-1' },
      EXEC,
    )) as { ok: boolean; head?: string; revalidate?: unknown }
    expect(retried).toMatchObject({ ok: true, head: NEXT })
    expect(retried.revalidate).toBeUndefined()
    expect(pushes).toBe(2)
    expect(
      current.git.calls.some((call) => call.args[0] === 'push' && call.args.includes('--force')),
    ).toBe(false)
  })

  it('escalates an unchanged conflict once even when the CI result turns green', async () => {
    const obligation = { baseHead: NEXT, branchHead: HEAD }
    let checkRuns = [{ name: 'ci', status: 'completed', conclusion: 'failure' }]
    const current = await approvedH1({
      mergeable: 'CONFLICTING',
      apiHandler: (method, path) =>
        method === 'GET' && path.includes('/check-runs')
          ? { status: 200, data: { check_runs: checkRuns } }
          : undefined,
    })
    current.reviews.integrationStatus = () =>
      Promise.resolve({
        readiness: { ready: false, state: 'incomplete', detail: '', remedy: '' },
        state: 'review-required' as const,
        conflictAt: obligation,
      })
    const firstScan = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(firstScan.decisions[0]?.action).toBe('escalate')
    const first = (await current.tool.execute({ action: 'escalate', pullRequest: 5 }, EXEC)) as {
      escalated: boolean
    }
    expect(first.escalated).toBe(true)
    expect(current.api.calls.filter((call) => call.method === 'POST')).toHaveLength(1)
    expect((await readMonitorRecord(current.root, 5))?.conflictEscalation).toEqual(obligation)
    checkRuns = [{ name: 'ci', status: 'completed', conclusion: 'success' }]
    const secondScan = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(secondScan.decisions[0]?.action).toBe('wait')
    const second = (await current.tool.execute({ action: 'escalate', pullRequest: 5 }, EXEC)) as {
      escalated?: boolean
      ok?: boolean
    }
    expect(second.escalated).not.toBe(true)
    expect(second).toMatchObject({ ok: false })
    expect(current.api.calls.filter((call) => call.method === 'POST')).toHaveLength(1)
    expect((await readMonitorRecord(current.root, 5))?.conflictEscalation).toEqual(obligation)
  })

  it('escalates a new conflict after a check-failure notice instead of inheriting it', async () => {
    const obligation = { baseHead: NEXT, branchHead: HEAD }
    let checkRuns = [
      {
        name: 'ci',
        status: 'completed',
        conclusion: 'failure',
        head_sha: HEAD,
        check_suite: { id: 42 },
        run_attempt: 1,
      },
    ]
    const mergeableHolder = { value: 'MERGEABLE' }
    const current = await approvedH1({
      mergeableHolder,
      apiHandler: (method, path) =>
        method === 'GET' && path.includes('/check-runs')
          ? { status: 200, data: { check_runs: checkRuns } }
          : undefined,
      mergeGate: {
        authorize: () => Promise.resolve({ ok: true as const }),
        baseUpdate: () =>
          Promise.resolve({
            ok: false as const,
            reason: 'the automatic merge conflicts with the base',
            conflict: obligation,
          }),
      },
    })
    const notices = () => current.api.calls.filter((call) => call.method === 'POST')
    await current.tool.execute({ action: 'scan' }, EXEC)
    const first = checkRuns[0]
    if (first === undefined) throw new Error('missing check')
    checkRuns = [{ ...first, run_attempt: 2 }]
    const red = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(red.decisions[0]?.action).toBe('escalate')
    expect(await current.tool.execute({ action: 'escalate', pullRequest: 5 }, EXEC)).toMatchObject({
      escalated: true,
    })
    expect(notices()).toHaveLength(1)
    expect(JSON.stringify(notices()[0]?.body)).toContain('checks failed twice')

    mergeableHolder.value = 'CONFLICTING'
    current.git.run = async (command, args) => {
      const stub = new Stub((cmd, argv) => {
        if (cmd === 'git' && argv[0] === 'worktree' && argv[1] === 'list') {
          return worktreeListing(current.root)
        }
        if (cmd === 'git' && argv[0] === 'remote' && argv[1] === 'get-url') {
          return ok('https://github.com/owner/repo.git\n')
        }
        if (cmd === 'git' && argv[0] === 'rev-parse' && argv[1] === '--abbrev-ref') {
          return ok('automation/impl/auth\n')
        }
        if (cmd === 'git' && argv[0] === 'rev-parse') return ok(`${HEAD}\n`)
        return ok()
      })
      const result = await stub.run(command, args)
      current.git.calls.push(...stub.calls)
      return result
    }
    const { acquireCheckoutLock } = await import('../src/host/state.ts')
    await acquireCheckoutLock({
      root: current.root,
      job: 'monitor',
      runId: 'run-1',
      git: new Stub((command, args) =>
        command === 'git' && args[0] === 'rev-parse' ? ok('automation/impl/auth\n') : ok(),
      ),
      ttlMs: 600_000,
      waitMs: 0,
      now: () => NOW,
    })
    expect(
      await current.tool.execute({ action: 'update', pullRequest: 5, runId: 'run-1' }, EXEC),
    ).toMatchObject({ ok: false, conflict: true, obligation })
    expect(current.git.calls.some((call) => call.args[0] === 'push')).toBe(false)
    current.reviews.integrationStatus = () =>
      Promise.resolve({
        readiness: {
          ready: false,
          state: 'incomplete',
          detail: 'the recorded merge conflict has no completed resolution',
          remedy: 'resolve the conflict on the branch',
        },
        state: 'review-required' as const,
        conflictAt: obligation,
      })
    checkRuns = [
      {
        name: 'ci',
        status: 'completed',
        conclusion: 'success',
        head_sha: HEAD,
        check_suite: { id: 42 },
        run_attempt: 3,
      },
    ]
    const green = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(green.decisions[0]?.action).toBe('escalate')
    expect(await current.tool.execute({ action: 'escalate', pullRequest: 5 }, EXEC)).toMatchObject({
      escalated: true,
    })
    expect(notices()).toHaveLength(2)
    expect(JSON.stringify(notices()[1]?.body)).toContain('merge conflicts')
    expect((await readMonitorRecord(current.root, 5))?.conflictEscalation).toEqual(obligation)

    const after = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(after.decisions[0]?.action).toBe('wait')
    expect(await current.tool.execute({ action: 'escalate', pullRequest: 5 }, EXEC)).toMatchObject({
      escalated: false,
    })
    expect(notices()).toHaveLength(2)
  })

  it('escalates a new conflict after a legacy CI notice instead of carrying its timestamp', async () => {
    const obligation = { baseHead: NEXT, branchHead: HEAD }
    const checkRuns = [
      {
        name: 'ci',
        status: 'completed',
        conclusion: 'success',
        head_sha: HEAD,
        check_suite: { id: 42 },
        run_attempt: 3,
      },
    ]
    const mergeableHolder = { value: 'CONFLICTING' }
    const current = await approvedH1({
      mergeableHolder,
      apiHandler: (method, path) =>
        method === 'GET' && path.includes('/check-runs')
          ? { status: 200, data: { check_runs: checkRuns } }
          : undefined,
      mergeGate: {
        authorize: () => Promise.resolve({ ok: true as const }),
        baseUpdate: () =>
          Promise.resolve({
            ok: false as const,
            reason: 'the automatic merge conflicts with the base',
            conflict: obligation,
          }),
      },
    })
    // A legacy record written by the previous version after its repeated CI notice.
    await writeMonitorRecord(current.root, 5, {
      processedReviews: [5],
      failures: 2,
      failureKey: `${HEAD}:ci:legacy`,
      escalatedAt: new Date(NOW - 60_000).toISOString(),
    })
    current.git.run = async (command, args) => {
      const stub = new Stub((cmd, argv) => {
        if (cmd === 'git' && argv[0] === 'worktree' && argv[1] === 'list') {
          return worktreeListing(current.root)
        }
        if (cmd === 'git' && argv[0] === 'remote' && argv[1] === 'get-url') {
          return ok('https://github.com/owner/repo.git\n')
        }
        if (cmd === 'git' && argv[0] === 'rev-parse' && argv[1] === '--abbrev-ref') {
          return ok('automation/impl/auth\n')
        }
        if (cmd === 'git' && argv[0] === 'rev-parse') return ok(`${HEAD}\n`)
        return ok()
      })
      const result = await stub.run(command, args)
      current.git.calls.push(...stub.calls)
      return result
    }
    const { acquireCheckoutLock } = await import('../src/host/state.ts')
    await acquireCheckoutLock({
      root: current.root,
      job: 'monitor',
      runId: 'run-1',
      git: new Stub((command, args) =>
        command === 'git' && args[0] === 'rev-parse' ? ok('automation/impl/auth\n') : ok(),
      ),
      ttlMs: 600_000,
      waitMs: 0,
      now: () => NOW,
    })
    expect(
      await current.tool.execute({ action: 'update', pullRequest: 5, runId: 'run-1' }, EXEC),
    ).toMatchObject({ ok: false, conflict: true, obligation })
    expect((await readMonitorRecord(current.root, 5))?.escalatedAt).toBeUndefined()
    expect(current.api.calls.filter((call) => call.method === 'POST')).toHaveLength(0)
    current.reviews.integrationStatus = () =>
      Promise.resolve({
        readiness: {
          ready: false,
          state: 'incomplete',
          detail: 'the recorded merge conflict has no completed resolution',
          remedy: 'resolve the conflict on the branch',
        },
        state: 'review-required' as const,
        conflictAt: obligation,
      })
    const green = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(green.decisions[0]?.action).toBe('escalate')
    const cleared = await readMonitorRecord(current.root, 5)
    expect(cleared?.conflictEscalation).toBeUndefined()
    expect(cleared?.escalatedAt).toBeUndefined()
    expect(cleared?.failures).toBe(0)
    expect(cleared?.failureKey).toBeUndefined()
    expect(await current.tool.execute({ action: 'escalate', pullRequest: 5 }, EXEC)).toMatchObject({
      escalated: true,
    })
    const notices = current.api.calls.filter((call) => call.method === 'POST')
    expect(notices).toHaveLength(1)
    expect(JSON.stringify(notices[0]?.body)).toContain('merge conflicts')
    expect(JSON.stringify(notices[0]?.body)).not.toContain('checks failed twice')
    const finalRecord = await readMonitorRecord(current.root, 5)
    expect(finalRecord?.conflictEscalation).toEqual(obligation)
    expect(finalRecord?.escalatedAt).toBeDefined()
    expect(finalRecord?.checkNotificationAt).toBeUndefined()
    expect(finalRecord?.stallEscalatedAt).toBeUndefined()
    const after = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(after.decisions[0]?.action).toBe('wait')
    expect(await current.tool.execute({ action: 'escalate', pullRequest: 5 }, EXEC)).toMatchObject({
      escalated: false,
    })
    expect(current.api.calls.filter((call) => call.method === 'POST')).toHaveLength(1)
  })

  it('binds a legacy conflict escalation to the current pair before green CI clears it', async () => {
    const obligation = { baseHead: NEXT, branchHead: HEAD }
    let checkRuns = [{ name: 'ci', status: 'completed', conclusion: 'failure' }]
    const current = await approvedH1({
      mergeable: 'CONFLICTING',
      apiHandler: (method, path) =>
        method === 'GET' && path.includes('/check-runs')
          ? { status: 200, data: { check_runs: checkRuns } }
          : undefined,
    })
    current.reviews.integrationStatus = () =>
      Promise.resolve({
        readiness: {
          ready: false,
          state: 'incomplete',
          detail: 'the recorded merge conflict has no completed resolution',
          remedy: 'resolve the conflict on the branch',
        },
        state: 'review-required' as const,
        conflictAt: obligation,
      })
    // Legacy records predate the separate check and stall notice markers; their
    // timestamp is the only evidence of the earlier conflict escalation.
    await writeMonitorRecord(current.root, 5, {
      processedReviews: [5],
      escalatedAt: new Date(NOW - 60_000).toISOString(),
      failures: 1,
      failureKey: `${HEAD}:ci:old`,
    })
    const red = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(red.decisions[0]?.action).toBe('wait')
    checkRuns = [{ name: 'ci', status: 'completed', conclusion: 'success' }]
    const green = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(green.decisions[0]?.action).toBe('wait')
    const record = await readMonitorRecord(current.root, 5)
    expect(record?.conflictEscalation).toEqual(obligation)
    expect(record?.escalatedAt).toBeUndefined()
    expect(record?.checkNotificationAt).toBeUndefined()
    expect(record?.failures).toBe(0)
    expect(record?.failureKey).toBeUndefined()
    const second = (await current.tool.execute({ action: 'escalate', pullRequest: 5 }, EXEC)) as {
      escalated?: boolean
      ok?: boolean
    }
    expect(second.escalated).not.toBe(true)
    expect(second).toMatchObject({ ok: false })
    expect(current.api.calls.filter((call) => call.method === 'POST')).toHaveLength(0)
  })

  it('migrates a legacy conflict escalation to its old pair before a new base conflict replaces it', async () => {
    const previous = { baseHead: NEXT, branchHead: HEAD }
    const resolution = 'c'.repeat(40)
    const advancedBase = 'd'.repeat(40)
    const nextConflict = { baseHead: advancedBase, branchHead: resolution }
    let obligation = previous
    let checkRuns: unknown[] = []
    const current = await harness({
      mergeable: 'CONFLICTING',
      headRefOid: resolution,
      baseRefOid: advancedBase,
      apiHandler: (method, path) =>
        method === 'GET' && path.includes('/check-runs')
          ? { status: 200, data: { check_runs: checkRuns } }
          : undefined,
      mergeGate: {
        authorize: () => Promise.resolve({ ok: true as const }),
        baseUpdate: () => {
          obligation = nextConflict
          return Promise.resolve({
            ok: false as const,
            reason: 'the automatic merge conflicts with the base',
            conflict: nextConflict,
          })
        },
      },
    })
    await writePresentation(current.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await writeMonitorRecord(current.root, 5, {
      processedReviews: [5],
      escalatedAt: new Date(NOW - 60_000).toISOString(),
    })
    current.reviews.integrationStatus = () =>
      Promise.resolve({
        readiness: {
          ready: false,
          state: 'incomplete',
          detail: 'the recorded merge conflict has no completed resolution',
          remedy: 'resolve the conflict on the branch',
        },
        state: 'review-required' as const,
        conflictAt: obligation,
      })
    current.git.run = async (command, args) => {
      const stub = new Stub((cmd, argv) => {
        if (cmd === 'git' && argv[0] === 'worktree' && argv[1] === 'list') {
          return worktreeListing(current.root)
        }
        if (cmd === 'git' && argv[0] === 'remote' && argv[1] === 'get-url') {
          return ok('https://github.com/owner/repo.git\n')
        }
        if (cmd === 'git' && argv[0] === 'rev-parse' && argv[1] === '--abbrev-ref') {
          return ok('automation/impl/auth\n')
        }
        if (cmd === 'git' && argv[0] === 'rev-parse') return ok(`${resolution}\n`)
        if (cmd === 'git' && argv[0] === 'merge-base') return ok()
        if (cmd === 'git' && argv[0] === 'ls-files') return ok('')
        return ok()
      })
      const result = await stub.run(command, args)
      current.git.calls.push(...stub.calls)
      return result
    }
    const { acquireCheckoutLock } = await import('../src/host/state.ts')
    await acquireCheckoutLock({
      root: current.root,
      job: 'monitor',
      runId: 'run-1',
      git: new Stub((command, args) =>
        command === 'git' && args[0] === 'rev-parse' ? ok('automation/impl/auth\n') : ok(),
      ),
      ttlMs: 600_000,
      waitMs: 0,
      now: () => NOW,
    })
    expect(
      await current.tool.execute({ action: 'update', pullRequest: 5, runId: 'run-1' }, EXEC),
    ).toMatchObject({ ok: false, conflict: true, obligation: nextConflict })
    const migrated = await readMonitorRecord(current.root, 5)
    expect(migrated?.conflictEscalation).toEqual(previous)
    expect(migrated?.escalatedAt).toBeUndefined()

    const restarted = buildMonitorTool({
      resolveRoot: () => current.root,
      gh: current.gh,
      git: current.git,
      token: () => Promise.resolve('app-token'),
      api: current.api,
      receipts: () => current.receipts,
      reviews: () => current.reviews,
      readConfig: () => ({
        ...parseBacklogConfig(undefined, current.root),
        repository: 'owner/repo',
      }),
      now: () => NOW,
    })
    const empty = (await restarted.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(empty.decisions[0]?.action).toBe('escalate')
    checkRuns = [{ name: 'ci', status: 'completed', conclusion: 'success' }]
    const green = (await restarted.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(green.decisions[0]?.action).toBe('escalate')
    expect(await restarted.execute({ action: 'escalate', pullRequest: 5 }, EXEC)).toMatchObject({
      escalated: true,
    })
    expect(current.api.calls.filter((call) => call.method === 'POST')).toHaveLength(1)
    const afterEscalation = await readMonitorRecord(current.root, 5)
    expect(afterEscalation?.conflictEscalation).toEqual(nextConflict)
    expect(afterEscalation?.escalatedAt).toBeDefined()
    const waiting = (await restarted.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(waiting.decisions[0]?.action).toBe('wait')
    expect(await restarted.execute({ action: 'escalate', pullRequest: 5 }, EXEC)).toMatchObject({
      escalated: false,
    })
    expect(current.api.calls.filter((call) => call.method === 'POST')).toHaveLength(1)
  })

  it('defers owner remark delivery and confirmation until the conflict is resolved', async () => {
    const obligation = { baseHead: NEXT, branchHead: HEAD }
    const ownerRemark = outstandingRemarks(
      entry({
        comments: [
          {
            id: 7,
            login: 'owner',
            createdAt: '2026-01-01T02:00:00.000Z',
            body: 'please fix this before merging',
          },
        ],
      }),
      IDENTITY,
    ).find((remark) => remark.id === 'comment:7')
    if (ownerRemark === undefined) throw new Error('missing owner remark')
    const current = await approvedH1({
      mergeable: 'CONFLICTING',
      comments: [
        {
          id: 7,
          user: { login: 'owner' },
          created_at: '2026-01-01T02:00:00.000Z',
          body: 'please fix this before merging',
        },
        {
          id: 8,
          user: { login: IDENTITY.appLogin, id: IDENTITY.appAccountId, type: 'Bot' },
          created_at: '2026-01-01T02:05:00.000Z',
          body: `Handled.\n\n${replyMarker(ownerRemark)}`,
        },
      ],
    })
    current.reviews.integrationStatus = () =>
      Promise.resolve({
        readiness: { ready: false, state: 'incomplete', detail: '', remedy: '' },
        state: 'review-required' as const,
        conflictAt: obligation,
      })
    await writeIssueBinding(current.root, {
      version: 1,
      repository: 'owner/repo',
      issue: 7,
      checkout: current.root,
      taskId: 'task-7',
      sessionId: 'session-7',
      status: 'active',
      change: 'auth',
      participation: 'label-driven',
      stageHistory: [],
      deliveries: [],
      pendingWrites: [],
      replies: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })
    let localHead = HEAD
    current.git.run = async (command, args) => {
      const stub = new Stub((cmd, argv) => {
        if (cmd === 'git' && argv[0] === 'worktree' && argv[1] === 'list') {
          return worktreeListing(current.root)
        }
        if (cmd === 'git' && argv[0] === 'remote' && argv[1] === 'get-url') {
          return ok('https://github.com/owner/repo.git\n')
        }
        if (cmd === 'git' && argv[0] === 'rev-parse' && argv[1] === '--abbrev-ref') {
          return ok('automation/impl/auth\n')
        }
        if (cmd === 'git' && argv[0] === 'rev-parse') return ok(`${localHead}\n`)
        if (cmd === 'git' && argv[0] === 'merge-base') return ok()
        if (cmd === 'git' && argv[0] === 'ls-files') return ok('')
        return ok()
      })
      const result = await stub.run(command, args)
      current.git.calls.push(...stub.calls)
      return result
    }
    const prompts: unknown[] = []
    const tool = buildMonitorTool({
      resolveRoot: () => current.root,
      gh: current.gh,
      git: current.git,
      token: () => Promise.resolve('app-token'),
      api: current.api,
      receipts: () => current.receipts,
      reviews: () => current.reviews,
      readConfig: () => ({
        ...parseBacklogConfig(undefined, current.root),
        repository: 'owner/repo',
      }),
      now: () => NOW,
      sessions: () => ({
        prompt: async (request) => {
          prompts.push(request)
          return { accepted: true }
        },
      }),
    })
    const blocked = (await tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{
        action: string
        remarks?: Array<{ id: string }>
        remarksDeferred?: boolean
      }>
      remarkDeliveries: unknown[]
    }
    expect(blocked.decisions[0]?.action).toBe('escalate')
    expect(blocked.decisions[0]?.remarks?.map((remark) => remark.id)).toEqual(['comment:7'])
    expect(blocked.decisions[0]?.remarksDeferred).toBe(true)
    expect(blocked.remarkDeliveries).toEqual([])
    expect(prompts).toHaveLength(0)
    const early = (await tool.execute({ action: 'confirm-reply', pullRequest: 5 }, EXEC)) as {
      ok: boolean
      confirmed: string[]
      pending: Array<{ id: string }>
    }
    expect(early).toMatchObject({
      ok: false,
      confirmed: [],
      pending: [expect.objectContaining({ id: 'comment:7' })],
    })
    expect(
      (await readMonitorRecord(current.root, 5))?.processedRemarks?.['comment:7'],
    ).toBeUndefined()
    localHead = 'c'.repeat(40)
    const resumed = (await tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{
        action: string
        remarks?: Array<{ id: string }>
        remarksDeferred?: boolean
      }>
    }
    expect(resumed.decisions[0]?.action).toBe('update')
    expect(resumed.decisions[0]?.remarks?.map((remark) => remark.id)).toEqual(['comment:7'])
    expect(resumed.decisions[0]?.remarksDeferred).toBeUndefined()
    const late = (await tool.execute({ action: 'confirm-reply', pullRequest: 5 }, EXEC)) as {
      ok: boolean
      confirmed: string[]
    }
    expect(late).toMatchObject({ ok: true, confirmed: ['comment:7'] })
    expect((await readMonitorRecord(current.root, 5))?.processedRemarks?.['comment:7']).toBe(
      ownerRemark.revision,
    )
  })

  it('keeps an owner remark deferred across an unknown mergeability until the saved conflict resolves', async () => {
    const obligation = { baseHead: NEXT, branchHead: HEAD }
    const ownerRemark = outstandingRemarks(
      entry({
        comments: [
          {
            id: 7,
            login: 'owner',
            createdAt: '2026-01-01T02:00:00.000Z',
            body: 'please fix this before merging',
          },
        ],
      }),
      IDENTITY,
    ).find((remark) => remark.id === 'comment:7')
    if (ownerRemark === undefined) throw new Error('missing owner remark')
    let localHead = HEAD
    const current = await approvedH1({
      mergeable: 'UNKNOWN',
      comments: [
        {
          id: 7,
          user: { login: 'owner' },
          created_at: '2026-01-01T02:00:00.000Z',
          body: 'please fix this before merging',
        },
        {
          id: 8,
          user: { login: IDENTITY.appLogin, id: IDENTITY.appAccountId, type: 'Bot' },
          created_at: '2026-01-01T02:05:00.000Z',
          body: `Handled.\n\n${replyMarker(ownerRemark)}`,
        },
      ],
    })
    current.reviews.integrationStatus = () =>
      Promise.resolve({
        readiness: {
          ready: false,
          state: 'incomplete',
          detail: 'the recorded merge conflict has no completed resolution',
          remedy: 'resolve the conflict on the branch',
        },
        state: 'review-required' as const,
        conflictAt: obligation,
      })
    current.git.run = async (command, args) => {
      const stub = new Stub((cmd, argv) => {
        if (cmd === 'git' && argv[0] === 'worktree' && argv[1] === 'list') {
          return worktreeListing(current.root)
        }
        if (cmd === 'git' && argv[0] === 'remote' && argv[1] === 'get-url') {
          return ok('https://github.com/owner/repo.git\n')
        }
        if (cmd === 'git' && argv[0] === 'rev-parse' && argv[1] === '--abbrev-ref') {
          return ok('automation/impl/auth\n')
        }
        if (cmd === 'git' && argv[0] === 'rev-parse') return ok(`${localHead}\n`)
        if (cmd === 'git' && argv[0] === 'merge-base') return ok()
        if (cmd === 'git' && argv[0] === 'ls-files') return ok('')
        return ok()
      })
      const result = await stub.run(command, args)
      current.git.calls.push(...stub.calls)
      return result
    }
    const blocked = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{
        action: string
        remarks?: Array<{ id: string }>
        remarksDeferred?: boolean
      }>
    }
    expect(blocked.decisions[0]).toMatchObject({ action: 'escalate', remarksDeferred: true })
    expect(blocked.decisions[0]?.remarks?.map((remark) => remark.id)).toEqual(['comment:7'])
    const early = (await current.tool.execute(
      { action: 'confirm-reply', pullRequest: 5 },
      EXEC,
    )) as { ok: boolean; confirmed: string[]; pending: Array<{ id: string }> }
    expect(early).toMatchObject({
      ok: false,
      confirmed: [],
      pending: [expect.objectContaining({ id: 'comment:7' })],
    })
    expect(
      (await readMonitorRecord(current.root, 5))?.processedRemarks?.['comment:7'],
    ).toBeUndefined()
    localHead = 'c'.repeat(40)
    const resumed = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{
        action: string
        remarks?: Array<{ id: string }>
        remarksDeferred?: boolean
      }>
    }
    expect(resumed.decisions[0]?.action).toBe('update')
    expect(resumed.decisions[0]?.remarksDeferred).toBeUndefined()
    expect(resumed.decisions[0]?.remarks?.map((remark) => remark.id)).toEqual(['comment:7'])
    const late = (await current.tool.execute(
      { action: 'confirm-reply', pullRequest: 5 },
      EXEC,
    )) as { ok: boolean; confirmed: string[] }
    expect(late).toMatchObject({ ok: true, confirmed: ['comment:7'] })
    expect((await readMonitorRecord(current.root, 5))?.processedRemarks?.['comment:7']).toBe(
      ownerRemark.revision,
    )
  })

  it('keeps a post-archive owner remark deferred until the saved conflict resolves', async () => {
    const obligation = { baseHead: NEXT, branchHead: HEAD }
    const ownerRemark = outstandingRemarks(
      entry({
        comments: [
          {
            id: 7,
            login: 'owner',
            createdAt: '2026-01-01T02:00:00.000Z',
            body: 'please fix this before merging',
          },
        ],
      }),
      IDENTITY,
    ).find((remark) => remark.id === 'comment:7')
    if (ownerRemark === undefined) throw new Error('missing owner remark')
    const archive = {
      change: 'auth',
      pullRequest: 5,
      h1: BEFORE,
      h2: HEAD,
      verified: true as const,
      archivedAt: '2026-01-01T01:30:00.000Z',
    }
    for (const mergeable of ['CONFLICTING', 'UNKNOWN']) {
      const decision = plan({
        pullRequest: {
          ...entry().pullRequest,
          headRefName: 'automation/impl/auth',
          mergeable,
        },
        reviews: [
          {
            id: 5,
            login: 'owner',
            state: 'APPROVED',
            commitId: BEFORE,
            submittedAt: APPROVED_AT,
          },
        ],
        comments: [
          {
            id: 7,
            login: 'owner',
            createdAt: '2026-01-01T02:00:00.000Z',
            body: 'please fix this before merging',
          },
        ],
        presentation: { headSha: BEFORE, presentedAt: PRESENTED_AT, commentId: 1 },
        approval: { reviewId: 5, commitSha: BEFORE, approvedAt: APPROVED_AT },
        monitor: { processedReviews: [5], archive },
        integrationStatus: {
          readiness: {
            ready: false,
            state: 'incomplete',
            detail: 'the recorded merge conflict has no completed resolution',
            remedy: 'resolve the conflict on the branch',
          },
          state: 'review-required',
          conflictAt: obligation,
        },
        localConflictResolution: 'unresolved',
      })
      expect(decision).toMatchObject({ action: 'unarchive', remarksDeferred: true })
      expect(decision?.remarks?.map((remark) => remark.id)).toEqual(['comment:7'])
    }
    let localHead = HEAD
    const current = await approvedArchiveH1({
      mergeable: 'UNKNOWN',
      comments: [
        {
          id: 7,
          user: { login: 'owner' },
          created_at: '2026-01-01T02:00:00.000Z',
          body: 'please fix this before merging',
        },
        {
          id: 8,
          user: { login: IDENTITY.appLogin, id: IDENTITY.appAccountId, type: 'Bot' },
          created_at: '2026-01-01T02:05:00.000Z',
          body: `Handled.\n\n${replyMarker(ownerRemark)}`,
        },
      ],
    })
    await writeMonitorRecord(current.root, 5, { processedReviews: [5], archive })
    current.reviews.integrationStatus = () =>
      Promise.resolve({
        readiness: {
          ready: false,
          state: 'incomplete',
          detail: 'the recorded merge conflict has no completed resolution',
          remedy: 'resolve the conflict on the branch',
        },
        state: 'review-required' as const,
        conflictAt: obligation,
      })
    current.git.run = async (command, args) => {
      const stub = new Stub((cmd, argv) => {
        if (cmd === 'git' && argv[0] === 'worktree' && argv[1] === 'list') {
          return worktreeListing(current.root)
        }
        if (cmd === 'git' && argv[0] === 'remote' && argv[1] === 'get-url') {
          return ok('https://github.com/owner/repo.git\n')
        }
        if (cmd === 'git' && argv[0] === 'rev-parse' && argv[1] === '--abbrev-ref') {
          return ok('automation/impl/auth\n')
        }
        if (cmd === 'git' && argv[0] === 'rev-parse') return ok(`${localHead}\n`)
        if (cmd === 'git' && argv[0] === 'merge-base') return ok()
        if (cmd === 'git' && argv[0] === 'ls-files') return ok('')
        return ok()
      })
      const result = await stub.run(command, args)
      current.git.calls.push(...stub.calls)
      return result
    }
    const blocked = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{
        action: string
        remarks?: Array<{ id: string }>
        remarksDeferred?: boolean
      }>
    }
    expect(blocked.decisions[0]).toMatchObject({ action: 'unarchive', remarksDeferred: true })
    expect(blocked.decisions[0]?.remarks?.map((remark) => remark.id)).toEqual(['comment:7'])
    const early = (await current.tool.execute(
      { action: 'confirm-reply', pullRequest: 5 },
      EXEC,
    )) as { ok: boolean; confirmed: string[]; pending: Array<{ id: string }> }
    expect(early).toMatchObject({
      ok: false,
      confirmed: [],
      pending: [expect.objectContaining({ id: 'comment:7' })],
    })
    expect(
      (await readMonitorRecord(current.root, 5))?.processedRemarks?.['comment:7'],
    ).toBeUndefined()
    localHead = 'c'.repeat(40)
    const resumed = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{
        action: string
        remarks?: Array<{ id: string }>
        remarksDeferred?: boolean
      }>
    }
    expect(resumed.decisions[0]?.remarksDeferred).toBeUndefined()
    expect(resumed.decisions[0]?.remarks?.map((remark) => remark.id)).toEqual(['comment:7'])
    const late = (await current.tool.execute(
      { action: 'confirm-reply', pullRequest: 5 },
      EXEC,
    )) as { ok: boolean; confirmed: string[] }
    expect(late).toMatchObject({ ok: true, confirmed: ['comment:7'] })
    expect((await readMonitorRecord(current.root, 5))?.processedRemarks?.['comment:7']).toBe(
      ownerRemark.revision,
    )
  })
})

async function tempRoot(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'backlog-monitor-'))
  cleanups.push(async () => {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  return directory
}

function ok(stdout = ''): CommandResult {
  return { exitCode: 0, stdout, stderr: '' }
}

function worktreeListing(root: string, branch = 'automation/impl/auth'): CommandResult {
  const change = branch.startsWith('automation/impl/')
    ? branch.slice('automation/impl/'.length)
    : 'auth'
  const workspace = join(dirname(root), `${basename(root)}-change-${change}`)
  return ok(
    `worktree ${root}\nbranch refs/heads/main\n\nworktree ${workspace}\nbranch refs/heads/${branch}\n\n`,
  )
}

function workspaceOf(root: string, change = 'auth'): string {
  return join(dirname(root), `${basename(root)}-change-${change}`)
}

/** A real Git workspace holding one committed fixture for readiness checks. */
async function readinessWorkspace(files: Readonly<Record<string, string>>): Promise<string> {
  const directory = await tempRoot()
  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: directory, encoding: 'utf8' }).trim()
  git('init')
  git('config', 'user.name', 'readiness-test')
  git('config', 'user.email', 'readiness-test@example.test')
  git('config', 'core.autocrlf', 'false')
  for (const [relative, content] of Object.entries(files)) {
    await mkdir(dirname(join(directory, relative)), { recursive: true })
    await writeFile(join(directory, relative), content, 'utf8')
  }
  git('add', '-A')
  git('commit', '-m', 'readiness fixture')
  return directory
}

/** Offer the exact archive-successor git answers before a stub's fallback. */
function addArchiveProof(stub: Stub, h1: string, h2: string): void {
  const original = stub.run.bind(stub)
  stub.run = async (command, args) => {
    const proof = command === 'git' ? archiveSuccessorGitResult(args, h1, h2) : undefined
    if (proof !== undefined) {
      stub.calls.push({ args: [...args] })
      return proof
    }
    return await original(command, args)
  }
}

const ARCHIVE_SUCCESSOR_FILES: Readonly<Record<string, string>> = {
  'openspec/changes/auth/proposal.md': 'Fixes #7\n',
  'openspec/changes/auth/tasks.md': '- [x] 1.1 Done\n',
  'openspec/changes/auth/specs/auth/spec.md':
    '## ADDED Requirements\n\n### Requirement: New\n\nThe system SHALL archive.\n',
}
const ARCHIVE_SPEC_BEFORE =
  '# Auth Specification\n\n## Purpose\nOriginal purpose.\n\n## Requirements\n'
const ARCHIVE_SPEC_AFTER = `${ARCHIVE_SPEC_BEFORE}\n### Requirement: New\n\nThe system SHALL archive.\n`

/** A valid H1 -> H2 archive-only git response for monitor successor proofs. */
function archiveSuccessorGitResult(
  args: readonly string[],
  h1: string = HEAD,
  h2: string = NEXT,
): CommandResult | undefined {
  if (args[0] === 'rev-list' && args.includes('--parents')) return ok(`${h2} ${h1}\n`)
  if (args[0] === 'diff' && args.includes('--name-status')) {
    const entries = Object.keys(ARCHIVE_SUCCESSOR_FILES).map(
      (path) =>
        `R100\t${path}\topenspec/changes/archive/2026-01-01-auth/${path.slice('openspec/changes/auth/'.length)}`,
    )
    entries.push('M\topenspec/specs/auth/spec.md')
    return ok(`${entries.join('\n')}\n`)
  }
  if (args[0] === 'ls-tree') {
    const revision = args[4]
    const prefix = args[6] ?? ''
    let paths: string[] = []
    if (
      revision === h1 &&
      (prefix === 'openspec/changes/auth' || prefix.startsWith('openspec/changes/auth/'))
    ) {
      const normalized = prefix.endsWith('/') ? prefix : `${prefix}/`
      paths = Object.keys(ARCHIVE_SUCCESSOR_FILES).filter((path) => path.startsWith(normalized))
    } else if (revision === h2 && prefix.startsWith('openspec/changes/archive')) {
      const normalized = prefix.endsWith('/') ? prefix : `${prefix}/`
      paths = Object.keys(ARCHIVE_SUCCESSOR_FILES)
        .map(
          (path) =>
            `openspec/changes/archive/2026-01-01-auth/${path.slice('openspec/changes/auth/'.length)}`,
        )
        .filter((path) => path.startsWith(normalized))
    }
    return ok(paths.map((path) => `${path}\0`).join(''))
  }
  if (args[0] === 'show') {
    const spec = args[1] ?? ''
    const separator = spec.indexOf(':')
    const revision = spec.slice(0, separator)
    const path = spec.slice(separator + 1)
    if (path === 'openspec/specs/auth/spec.md') {
      if (revision === h1) return ok(ARCHIVE_SPEC_BEFORE)
      if (revision === h2) return ok(ARCHIVE_SPEC_AFTER)
    }
    if (revision === h1 && ARCHIVE_SUCCESSOR_FILES[path] !== undefined) {
      return ok(ARCHIVE_SUCCESSOR_FILES[path] ?? '')
    }
    const archivePrefix = 'openspec/changes/archive/2026-01-01-auth/'
    if (revision === h2 && path.startsWith(archivePrefix)) {
      const original = `openspec/changes/auth/${path.slice(archivePrefix.length)}`
      if (ARCHIVE_SUCCESSOR_FILES[original] !== undefined) {
        return ok(ARCHIVE_SUCCESSOR_FILES[original] ?? '')
      }
    }
  }
  return undefined
}

class Stub implements CommandRunner {
  readonly calls: Array<{ readonly args: readonly string[] }> = []

  constructor(
    private readonly handle: (command: string, args: readonly string[]) => CommandResult,
  ) {}

  run(command: string, args: readonly string[]): Promise<CommandResult> {
    this.calls.push({ args: [...args] })
    return Promise.resolve(this.handle(command, args))
  }
}

interface ApiCall {
  readonly method: string
  readonly path: string
  readonly body?: unknown
  readonly token?: string
}

class Api implements GithubApi {
  readonly calls: ApiCall[] = []

  constructor(
    private readonly handle: (
      method: string,
      path: string,
      body?: unknown,
    ) => {
      readonly status: number
      readonly data: unknown
    },
  ) {}

  request<T>(request: {
    readonly method: string
    readonly path: string
    readonly body?: unknown
    readonly token?: string
  }): Promise<{ readonly status: number; readonly data: T }> {
    this.calls.push({
      method: request.method,
      path: request.path,
      ...(request.body === undefined ? {} : { body: request.body }),
      ...(typeof request.token === 'string' ? { token: request.token } : {}),
    })
    return Promise.resolve(
      this.handle(request.method, request.path, request.body) as {
        readonly status: number
        readonly data: T
      },
    )
  }
}

const IDENTITY = { appLogin: 'dsh-agent[bot]', ownerLogin: 'owner', appAccountId: 4242 }
const REPOSITORY = 'owner/repo'

function greenChecks() {
  return [{ name: 'ci', status: 'completed', conclusion: 'success' as const }]
}

function entry(overrides: Partial<MonitorEntry> = {}): MonitorEntry {
  return {
    pullRequest: {
      number: 5,
      headRefName: 'automation/change/auth',
      headRefOid: HEAD,
      baseRefName: 'main',
      author: IDENTITY.appLogin,
      authorAccount: { login: IDENTITY.appLogin, id: IDENTITY.appAccountId, type: 'Bot' },
      headRepositoryOwner: 'owner',
      headRepository: 'owner/repo',
      baseRepository: 'owner/repo',
      mergeable: 'MERGEABLE',
    },
    reviews: [
      {
        id: 5,
        login: 'owner',
        state: 'APPROVED',
        commitId: HEAD,
        submittedAt: APPROVED_AT,
      },
    ],
    comments: [],
    checks: greenChecks(),
    presentation: { headSha: HEAD, presentedAt: PRESENTED_AT, commentId: 1 },
    receipt: 'match',
    integration: false,
    ...overrides,
  }
}

function plan(
  overrides: Partial<MonitorEntry> = {},
  extra: { readonly created?: number; readonly escalated?: boolean } = {},
) {
  return planMonitor({
    entries: [entry(overrides)],
    identity: IDENTITY,
    repository: REPOSITORY,
    now: extra.created ?? NOW,
    escalationShown: extra.escalated === true ? new Set([5]) : undefined,
  })[0]
}

describe('monitor review filter', () => {
  it('accepts only the owner approval on the presented head after the presentation', () => {
    expect(
      acceptedMonitorApproval({
        reviews: entry().reviews,
        presentation: entry().presentation,
        ...IDENTITY,
      }),
    ).toMatchObject({ id: 5 })
    const lines = ignoredReviewLines({
      reviews: [
        {
          id: 1,
          login: 'dsh-agent[bot]',
          state: 'APPROVED',
          commitId: HEAD,
          submittedAt: APPROVED_AT,
        },
        { id: 2, login: 'stranger', state: 'APPROVED', commitId: HEAD, submittedAt: APPROVED_AT },
        {
          id: 3,
          login: 'owner',
          state: 'APPROVED',
          commitId: HEAD,
          submittedAt: '2025-12-31T23:59:00.000Z',
        },
        { id: 4, login: 'owner', state: 'APPROVED', commitId: NEXT, submittedAt: APPROVED_AT },
      ],
      presentation: entry().presentation,
      ...IDENTITY,
    })
    expect(lines.join('\n')).toContain("app's own")
    expect(lines.join('\n')).toContain('foreign account')
    expect(lines.join('\n')).toContain('before the presentation')
    expect(lines.join('\n')).toContain('another head')
    expect(
      acceptedMonitorApproval({
        reviews: [
          {
            id: 9,
            login: 'dsh-agent[bot]',
            state: 'APPROVED',
            commitId: HEAD,
            submittedAt: APPROVED_AT,
          },
        ],
        presentation: entry().presentation,
        ...IDENTITY,
      }),
    ).toBeUndefined()
  })

  it('treats a changes-requested review and an owner comment as a remark', () => {
    const remark = plan({
      reviews: [
        {
          id: 6,
          login: 'owner',
          state: 'CHANGES_REQUESTED',
          commitId: HEAD,
          submittedAt: '2026-01-01T02:00:00.000Z',
        },
      ],
    })
    expect(remark?.action).toBe('update')
    const comment = plan({
      comments: [
        { id: 7, login: 'owner', createdAt: '2026-01-01T02:00:00.000Z' },
        { id: 8, login: 'dsh-agent[bot]', createdAt: '2026-01-01T03:00:00.000Z' },
      ],
    })
    expect(comment?.action).toBe('update')
    expect(comment?.ignored).toEqual([])
  })

  it('ignores an approval before the presentation and a new head invalidates the old one', () => {
    const early = plan({
      reviews: [
        {
          id: 5,
          login: 'owner',
          state: 'APPROVED',
          commitId: HEAD,
          submittedAt: '2025-12-31T00:00:00.000Z',
        },
      ],
    })
    expect(early?.action).toBe('wait')
    const moved = plan({
      pullRequest: { ...entry().pullRequest, headRefOid: NEXT },
    })
    expect(moved?.action).toBe('present')
  })

  it('recognises the app in the GitHub CLI format and still refuses foreign authors and forks', () => {
    const cliApp = plan({ pullRequest: { ...entry().pullRequest, author: 'app/dsh-agent' } })
    expect(cliApp?.kind).toBe('proposal')
    expect(cliApp?.action).toBe('approve')
    // The foreign-author and fork refusals stay.
    expect(plan({ pullRequest: { ...entry().pullRequest, author: 'stranger' } })?.action).toBe(
      'ignore',
    )
    expect(
      plan({ pullRequest: { ...entry().pullRequest, headRepositoryOwner: 'fork' } })?.action,
    ).toBe('ignore')
  })
})

describe('monitor context and successor rules', () => {
  it('merges the verified archive head from the standing H1 approval without requesting H2 approval', () => {
    const archive = {
      change: 'auth',
      pullRequest: 5,
      h1: HEAD,
      h2: NEXT,
      verified: true as const,
      archivedAt: new Date(NOW).toISOString(),
    }
    const entryWith = (overrides: Partial<MonitorEntry> = {}): MonitorEntry =>
      entry({
        pullRequest: {
          ...entry().pullRequest,
          headRefName: 'automation/impl/auth',
          headRefOid: NEXT,
        },
        presentation: { headSha: HEAD, presentedAt: PRESENTED_AT, commentId: 1 },
        reviews: [
          {
            id: 5,
            login: 'owner',
            state: 'APPROVED',
            commitId: HEAD,
            submittedAt: APPROVED_AT,
          },
        ],
        approval: { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT },
        monitor: {
          processedReviews: [5],
          archive,
        },
        receipt: 'match',
        integration: true,
        ...overrides,
      })
    const mergedFromH1 = planMonitor({
      entries: [entryWith()],
      identity: IDENTITY,
      repository: REPOSITORY,
      now: NOW,
    })[0]
    expect(mergedFromH1?.action).toBe('merge')
    expect(mergedFromH1?.reasons.join(' ')).toMatch(/standing H1 approval/u)
    const revoked = planMonitor({
      entries: [
        entryWith({
          reviews: [],
        }),
      ],
      identity: IDENTITY,
      repository: REPOSITORY,
      now: NOW,
    })[0]
    expect(revoked?.action).toBe('unarchive')
    expect(revoked?.reasons.join(' ')).toMatch(/standing H1 approval is no longer valid/u)
  })

  it('routes two owner comments with equal timestamps by event identity', () => {
    const remarks = outstandingRemarks(
      entry({
        comments: [
          { id: 101, login: 'owner', createdAt: '2026-01-01T02:00:00.000Z', body: 'first' },
          { id: 102, login: 'owner', createdAt: '2026-01-01T02:00:00.000Z', body: 'second' },
        ],
      }),
      IDENTITY,
    )
    expect(remarks.map((remark) => remark.id)).toEqual(['comment:101', 'comment:102'])
    const decision = plan({
      comments: [
        { id: 101, login: 'owner', createdAt: '2026-01-01T02:00:00.000Z', body: 'first' },
        { id: 102, login: 'owner', createdAt: '2026-01-01T02:00:00.000Z', body: 'second' },
      ],
    })
    expect(decision?.action).toBe('update')
    expect(decision?.remarks?.map((remark) => remark.id)).toEqual(['comment:101', 'comment:102'])
  })

  it('processes an edited owner remark as a new revision and confirms its reply before completion', async () => {
    const first = outstandingRemarks(
      entry({
        comments: [
          { id: 101, login: 'owner', createdAt: '2026-01-01T02:00:00.000Z', body: 'fix one' },
        ],
      }),
      IDENTITY,
    )[0]
    if (first === undefined) throw new Error('missing remark')
    const processed = { 'comment:101': first.revision }
    expect(
      outstandingRemarks(
        entry({
          monitor: { processedRemarks: processed },
          comments: [
            { id: 101, login: 'owner', createdAt: '2026-01-01T02:00:00.000Z', body: 'fix one' },
          ],
        }),
        IDENTITY,
      ),
    ).toEqual([])
    const edited = outstandingRemarks(
      entry({
        monitor: { processedRemarks: processed },
        comments: [
          {
            id: 101,
            login: 'owner',
            createdAt: '2026-01-01T02:00:00.000Z',
            updatedAt: '2026-01-01T03:00:00.000Z',
            body: 'fix one and two',
          },
        ],
      }),
      IDENTITY,
    )
    expect(edited).toHaveLength(1)
    expect(edited[0]?.revision).not.toBe(first.revision)
    // A reply without the matching revision marker does not confirm the edit.
    const noMarker = entry({
      comments: [
        {
          id: 501,
          login: IDENTITY.appLogin,
          createdAt: '2026-01-01T03:05:00.000Z',
          body: 'Done',
        },
      ],
    })
    expect(remarkReplyConfirmed(noMarker, edited[0] ?? first, IDENTITY.appLogin)).toBe(false)
    const withMarker = entry({
      comments: [
        {
          id: 502,
          login: IDENTITY.appLogin,
          createdAt: '2026-01-01T03:05:00.000Z',
          body: `Addressed.\n\n${replyMarker(edited[0] ?? first)}`,
        },
      ],
    })
    expect(remarkReplyConfirmed(withMarker, edited[0] ?? first, IDENTITY.appLogin)).toBe(true)

    const comments = [
      {
        id: 101,
        user: { login: 'owner' },
        created_at: '2026-01-01T02:00:00.000Z',
        body: 'fix one and two',
        updated_at: '2026-01-01T03:00:00.000Z',
      },
      {
        id: 502,
        user: { login: IDENTITY.appLogin },
        created_at: '2026-01-01T03:05:00.000Z',
        body: `Addressed.\n\n${replyMarker(edited[0] ?? first)}`,
      },
    ]
    const current = await harness({ comments })
    const confirmed = (await current.tool.execute(
      { action: 'confirm-reply', pullRequest: 5 },
      EXEC,
    )) as { ok: boolean; confirmed: string[] }
    expect(confirmed).toMatchObject({ ok: true, confirmed: ['comment:101'] })
    expect((await readMonitorRecord(current.root, 5))?.processedRemarks?.['comment:101']).toBe(
      (edited[0] ?? first).revision,
    )
  })

  it('counts distinct failed CI attempts not repeated polls or multiple check jobs', async () => {
    expect(
      failedAttemptKeys(
        [
          {
            name: 'lint',
            status: 'completed',
            conclusion: 'failure',
            runId: 10,
            runAttempt: 1,
            headSha: HEAD,
          },
          {
            name: 'test',
            status: 'completed',
            conclusion: 'failure',
            runId: 10,
            runAttempt: 1,
            headSha: HEAD,
          },
        ],
        HEAD,
      ),
    ).toEqual([`${HEAD}:10:1`])
    const failedChecks = [
      {
        name: 'ci',
        status: 'completed',
        conclusion: 'failure',
        head_sha: HEAD,
        check_suite: { id: 10 },
        run_attempt: 1,
      },
    ]
    const current = await harness({ checks: failedChecks })
    await writePresentation(current.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await current.tool.execute({ action: 'scan' }, EXEC)
    expect((await readMonitorRecord(current.root, 5))?.failures).toBe(1)
    // A repeated poll of the same attempt and a second failed job in it do not count again.
    const firstCheck = failedChecks[0]
    if (firstCheck === undefined) throw new Error('missing check')
    failedChecks[0] = { ...firstCheck, name: 'ci', run_attempt: 1 }
    await current.tool.execute({ action: 'scan' }, EXEC)
    expect((await readMonitorRecord(current.root, 5))?.failures).toBe(1)
    failedChecks[0] = { ...firstCheck, name: 'ci', run_attempt: 2 }
    await current.tool.execute({ action: 'scan' }, EXEC)
    expect((await readMonitorRecord(current.root, 5))?.failures).toBe(2)
  })

  it('discovers an owner stage request from issue events on a later page and stops on incomplete evidence', async () => {
    const page1 = Array.from({ length: 100 }, (_, index) => ({
      id: index + 1,
      event: 'labeled',
      label: { name: `other-${String(index)}` },
      actor: { login: 'owner' },
      issue: { number: 1 },
    }))
    const later = await harness({
      apiHandler: (method, path) => {
        if (method === 'GET' && path.includes('/issues/events')) {
          return pageOf(path) === 1
            ? { status: 200, data: page1 }
            : {
                status: 200,
                data: [
                  {
                    id: 777,
                    event: 'labeled',
                    label: { name: 'openspec-propose' },
                    actor: { login: 'owner' },
                    issue: { number: 7 },
                    created_at: '2026-01-01T00:00:00.000Z',
                  },
                ],
              }
        }
        if (method === 'GET' && /\/issues\/7$/u.test(path)) {
          return {
            status: 200,
            data: { number: 7, state: 'OPEN', labels: [{ name: 'openspec-propose' }] },
          }
        }
        return undefined
      },
    })
    const scanned = (await later.tool.execute({ action: 'scan' }, EXEC)) as {
      issueRequests: Array<{ issue: number; stage: string; eventId: string }>
    }
    expect(scanned.issueRequests).toEqual([
      { issue: 7, stage: 'propose', eventId: '777', label: 'openspec-propose', actor: 'owner' },
    ])
    const incomplete = await harness({
      apiHandler: (method, path) => {
        if (method === 'GET' && path.includes('/issues/events')) {
          return pageOf(path) === 1
            ? { status: 200, data: page1 }
            : { status: 503, data: { message: 'unavailable' } }
        }
        return undefined
      },
    })
    await expect(incomplete.tool.execute({ action: 'scan' }, EXEC)).rejects.toThrow(
      /issue label events could not be read/u,
    )
  })

  it('renews the installation token at operation boundaries without owner fallback', async () => {
    const current = await harness()
    const tokens = ['ghs_first', 'ghs_second']
    let minted = 0
    const tool = buildMonitorTool({
      resolveRoot: () => current.root,
      gh: current.gh,
      git: current.git,
      token: () => {
        const value = tokens[Math.min(minted, tokens.length - 1)] ?? 'ghs_first'
        minted += 1
        return Promise.resolve(value)
      },
      api: current.api,
      receipts: () => current.receipts,
      reviews: () => current.reviews,
      readConfig: () => ({
        ...parseBacklogConfig(undefined, current.root),
        repository: 'owner/repo',
      }),
      now: () => NOW,
    })
    await tool.execute({ action: 'scan' }, EXEC)
    expect(minted).toBeGreaterThanOrEqual(2)
    expect(current.api.calls.some((call) => call.token === 'ghs_first')).toBe(true)
    expect(current.api.calls.some((call) => call.token === 'ghs_second')).toBe(true)
  })

  it('refuses archive work when the monitor lock expires during a slow git read', async () => {
    const current = await harness()
    await writePresentation(current.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await writeApproval(current.root, 5, { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT })
    await writeMonitorRecord(current.root, 5, { processedReviews: [5] })
    await mkdir(join(current.root, '.dsh', 'backlog', 'archives'), { recursive: true })
    await writeFile(
      join(current.root, '.dsh', 'backlog', 'archives', '5.json'),
      `${JSON.stringify({ change: 'auth', pullRequest: 5, h1: HEAD, reviewId: 5, digest: 'a'.repeat(64), preparedAt: new Date(APPROVED_AT).toISOString() })}\n`,
      'utf8',
    )
    const workspace = workspaceOf(current.root)
    await mkdir(join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth'), {
      recursive: true,
    })
    await writeFile(
      join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth', 'proposal.md'),
      'Fixes #7\n',
      'utf8',
    )
    const nowHolder = { value: NOW }
    const { acquireCheckoutLock } = await import('../src/host/state.ts')
    const lockGit = new Stub((command, args) =>
      command === 'git' && args[0] === 'rev-parse' ? ok('automation/impl/auth\n') : ok(),
    )
    await acquireCheckoutLock({
      root: current.root,
      job: 'monitor',
      runId: 'run-1',
      git: lockGit,
      ttlMs: 1_000,
      waitMs: 0,
      now: () => NOW,
    })
    const slowGit = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'worktree' && args[1] === 'list') {
        return worktreeListing(current.root)
      }
      if (command === 'git' && args[0] === 'remote' && args[1] === 'get-url') {
        return ok('https://github.com/owner/repo.git\n')
      }
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok('automation/impl/auth\n')
      }
      if (command === 'git' && args[0] === 'rev-parse') {
        nowHolder.value = NOW + 5_000
        return ok(`${HEAD}\n`)
      }
      if (command === 'git' && args[0] === 'ls-tree') {
        const revision = args[4]
        const prefix = args[6] ?? ''
        if (revision === HEAD && prefix === 'openspec/changes/auth') {
          return ok('openspec/changes/auth/proposal.md\0')
        }
        return ok('')
      }
      if (command === 'git' && args[0] === 'show') {
        if (args[1] === `${HEAD}:openspec/changes/auth/proposal.md`) return ok('Fixes #7\n')
        return ok('')
      }
      if (command === 'git' && args[0] === 'status') {
        return ok(
          ' D openspec/changes/auth/proposal.md\n?? openspec/changes/archive/2026-01-01-auth/proposal.md\n',
        )
      }
      return ok()
    })
    const gh = new Stub((command, args) => {
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') {
        return ok(
          JSON.stringify([
            {
              number: 5,
              headRefName: 'automation/impl/auth',
              headRefOid: HEAD,
              baseRefName: 'main',
              author: { login: IDENTITY.appLogin },
              headRepositoryOwner: { login: 'owner' },
              mergeable: 'MERGEABLE',
            },
          ]),
        )
      }
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'view') {
        return ok(
          JSON.stringify({
            headRefName: 'automation/impl/auth',
            headRefOid: HEAD,
            baseRefName: 'main',
            state: 'OPEN',
            author: { login: 'app/dsh-agent', is_bot: true },
            headRepository: { nameWithOwner: 'owner/repo' },
            headRepositoryOwner: { login: 'owner' },
            statusCheckRollup: [
              { __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' },
            ],
            reviews: [
              {
                id: 5,
                author: { login: 'owner' },
                state: 'APPROVED',
                commit: { oid: HEAD },
                submittedAt: APPROVED_AT,
              },
            ],
          }),
        )
      }
      return ok()
    })
    const tool = buildMonitorTool({
      resolveRoot: () => current.root,
      gh,
      git: slowGit,
      token: () => Promise.resolve('app-token'),
      api: current.api,
      receipts: () => current.receipts,
      reviews: () => current.reviews,
      readConfig: () => ({
        ...parseBacklogConfig(undefined, current.root),
        repository: 'owner/repo',
      }),
      now: () => nowHolder.value,
    })
    const result = (await tool.execute(
      { action: 'commit-archive', pullRequest: 5, runId: 'run-1', h1: HEAD },
      EXEC,
    )) as { ok: boolean; reason?: string }
    expect(result.ok).toBe(false)
    expect(result.reason).toMatch(/expired/u)
    expect(slowGit.calls.some((call) => call.args[0] === 'commit')).toBe(false)
  })

  it('converts a legacy H2 approval wait only after verifying the original live H1 approval and exact archive-only successor', async () => {
    const reviews = [
      {
        id: 5,
        user: { login: 'owner' },
        state: 'APPROVED',
        commit_id: HEAD,
        submitted_at: APPROVED_AT,
      },
      {
        id: 6,
        user: { login: 'owner' },
        state: 'APPROVED',
        commit_id: NEXT,
        submitted_at: '2026-01-01T02:00:00.000Z',
      },
    ]
    const legacy = await harness({
      headRefOid: NEXT,
      reviews,
      comments: [
        {
          id: 123,
          user: { login: IDENTITY.appLogin, id: IDENTITY.appAccountId, type: 'Bot' },
          created_at: '2026-01-01T00:45:00.000Z',
          body: `The automation presented head ${HEAD} for the owner's review. Approve this commit with the standard GitHub review.`,
        },
      ],
    })
    await writePresentation(legacy.root, 5, {
      headSha: NEXT,
      presentedAt: '2026-01-01T01:30:00.000Z',
      commentId: 1,
    })
    await writeApproval(legacy.root, 5, {
      reviewId: 6,
      commitSha: NEXT,
      approvedAt: '2026-01-01T02:00:00.000Z',
    })
    await writeMonitorRecord(legacy.root, 5, {
      processedReviews: [6],
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: HEAD,
        h2: NEXT,
        archivedAt: '2026-01-01T01:45:00.000Z',
      },
    })
    const toolWith = (parents: string) =>
      buildMonitorTool({
        resolveRoot: () => legacy.root,
        gh: legacy.gh,
        git: new Stub((command, args) =>
          command !== 'git'
            ? ok()
            : args[0] === 'worktree' && args[1] === 'list'
              ? worktreeListing(legacy.root)
              : args[0] === 'rev-list'
                ? ok(`${parents}\n`)
                : (archiveSuccessorGitResult(args) ?? ok()),
        ),
        token: () => Promise.resolve('app-token'),
        api: legacy.api,
        receipts: () => legacy.receipts,
        reviews: () => legacy.reviews,
        readConfig: () => ({
          ...parseBacklogConfig(undefined, legacy.root),
          repository: 'owner/repo',
        }),
        now: () => NOW,
      })
    const converted = (await toolWith(`${NEXT} ${HEAD}`).execute({ action: 'scan' }, EXEC)) as {
      legacyConversions: Array<Record<string, unknown>>
      decisions: Array<{ action: string }>
    }
    expect(converted.legacyConversions).toEqual([
      { pullRequest: 5, verified: true as const, h1: HEAD, h2: NEXT, h1ReviewId: 5, h2ReviewId: 6 },
    ])
    expect(converted.decisions[0]?.action).toBe('merge')
    expect(await readPresentation(legacy.root, 5)).toMatchObject({ headSha: NEXT, commentId: 1 })
    expect(await readApproval(legacy.root, 5)).toMatchObject({ reviewId: 6, commitSha: NEXT })

    const invalid = await harness({
      headRefOid: NEXT,
      reviews,
      comments: [
        {
          id: 123,
          user: { login: IDENTITY.appLogin, id: IDENTITY.appAccountId, type: 'Bot' },
          created_at: '2026-01-01T00:45:00.000Z',
          body: `The automation presented head ${HEAD} for the owner's review. Approve this commit with the standard GitHub review.`,
        },
      ],
    })
    await writePresentation(invalid.root, 5, {
      headSha: NEXT,
      presentedAt: '2026-01-01T01:30:00.000Z',
      commentId: 1,
    })
    await writeApproval(invalid.root, 5, {
      reviewId: 6,
      commitSha: NEXT,
      approvedAt: '2026-01-01T02:00:00.000Z',
    })
    await writeMonitorRecord(invalid.root, 5, {
      processedReviews: [6],
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: HEAD,
        h2: NEXT,
        archivedAt: '2026-01-01T01:45:00.000Z',
      },
    })
    const invalidTool = buildMonitorTool({
      resolveRoot: () => invalid.root,
      gh: invalid.gh,
      git: new Stub((command, args) =>
        command === 'git' && args[0] === 'worktree' && args[1] === 'list'
          ? worktreeListing(invalid.root)
          : command === 'git' && args[0] === 'rev-list'
            ? ok(`${NEXT} ${HEAD} ${'c'.repeat(40)}\n`)
            : ok(),
      ),
      token: () => Promise.resolve('app-token'),
      api: invalid.api,
      receipts: () => invalid.receipts,
      reviews: () => invalid.reviews,
      readConfig: () => ({
        ...parseBacklogConfig(undefined, invalid.root),
        repository: 'owner/repo',
      }),
      now: () => NOW,
    })
    const refused = (await invalidTool.execute({ action: 'scan' }, EXEC)) as {
      legacyConversions: unknown[]
      decisions: Array<{ action: string }>
    }
    expect(refused.legacyConversions).toEqual([])
    expect(refused.decisions[0]?.action).toBe('merge')
    expect(await readApproval(invalid.root, 5)).toMatchObject({ commitSha: NEXT, reviewId: 6 })
    const denied = (await invalidTool.execute({ action: 'merge', pullRequest: 5 }, EXEC)) as {
      ok: boolean
      reason?: string
    }
    expect(denied.ok).toBe(false)
    expect(denied.reason).toContain('exact archive-only successor')
  })

  it('renews the installation token immediately before each mutating API write', async () => {
    const current = await harness()
    const tokens = ['ghs_read', 'ghs_write', 'ghs_later']
    let minted = 0
    const tool = buildMonitorTool({
      resolveRoot: () => current.root,
      gh: current.gh,
      git: current.git,
      token: () => {
        const value = tokens[Math.min(minted, tokens.length - 1)] ?? 'ghs_read'
        minted += 1
        return Promise.resolve(value)
      },
      api: current.api,
      receipts: () => current.receipts,
      reviews: () => current.reviews,
      readConfig: () => ({
        ...parseBacklogConfig(undefined, current.root),
        repository: 'owner/repo',
      }),
      now: () => NOW,
    })
    await tool.execute({ action: 'present', pullRequest: 5 }, EXEC)
    expect(minted).toBeGreaterThanOrEqual(2)
    const post = current.api.calls.find((call) => call.method === 'POST')
    expect(post?.token).toBe('ghs_later')
    const reads = current.api.calls.filter((call) => call.method === 'GET')
    expect(reads.length).toBeGreaterThan(0)
    expect(reads.every((call) => call.token === 'ghs_read')).toBe(true)
    expect(post?.token).not.toBe(reads[0]?.token)
  })
})

describe('monitor reconciliation and protection', () => {
  it('reconciles tracked merged and closed pull requests, resuming partial label transitions', async () => {
    const mergedState = await harness()
    const labels = new Map<number, string[]>([[7, ['openspec-apply', 'unrelated']]])
    const mergedGh = new Stub((command, args) => {
      if (command !== 'gh') return ok()
      if (args[0] === 'pr' && args[1] === 'list') return ok('[]')
      if (args[0] === 'pr' && args[1] === 'view') {
        return ok(
          JSON.stringify({
            state: 'MERGED',
            mergedAt: '2026-01-01T03:00:00.000Z',
            headRefName: 'automation/impl/auth',
            headRefOid: HEAD,
            baseRefName: 'main',
            mergeCommit: { oid: 'd'.repeat(40) },
            author: { login: IDENTITY.appLogin, id: IDENTITY.appAccountId, type: 'Bot' },
            headRepository: { nameWithOwner: 'owner/repo' },
            baseRepository: { nameWithOwner: 'owner/repo' },
            body: 'Refs #7\n',
          }),
        )
      }
      if (args[0] === 'issue' && args[1] === 'view') {
        const issue = Number(args[2])
        return ok(
          JSON.stringify({
            number: issue,
            state: 'OPEN',
            labels: (labels.get(issue) ?? []).map((name) => ({ name })),
          }),
        )
      }
      if (args[0] === 'issue' && args[1] === 'edit') {
        const issue = Number(args[2])
        const current = labels.get(issue) ?? []
        for (let index = 0; index < args.length; index += 1) {
          if (args[index] === '--add-label') {
            const label = args[index + 1] ?? ''
            if (!current.includes(label)) current.push(label)
          }
          if (args[index] === '--remove-label') {
            const label = args[index + 1] ?? ''
            const at = current.indexOf(label)
            if (at !== -1) current.splice(at, 1)
          }
        }
        labels.set(issue, current)
        return ok()
      }
      return ok()
    })
    await writeMonitorRecord(mergedState.root, 5, {
      processedReviews: [5],
      coveredIssues: [7],
      change: 'auth',
      kind: 'implementation',
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: BEFORE,
        h2: HEAD,
        verified: true as const,
        archivedAt: APPROVED_AT,
      },
    } as never)
    addArchiveProof(mergedState.git, BEFORE, HEAD)
    const mergedTool = buildMonitorTool({
      resolveRoot: () => mergedState.root,
      gh: mergedGh,
      git: mergedState.git,
      token: () => Promise.resolve('app-token'),
      api: mergedState.api,
      receipts: () => mergedState.receipts,
      reviews: () => mergedState.reviews,
      readConfig: () => ({
        ...parseBacklogConfig(undefined, mergedState.root),
        repository: 'owner/repo',
      }),
      now: () => NOW,
    })
    const merged = (await mergedTool.execute({ action: 'scan' }, EXEC)) as {
      trackedReconciled: Array<Record<string, unknown>>
    }
    expect(merged.trackedReconciled).toEqual([
      {
        pullRequest: 5,
        state: 'MERGED',
        transitions: [{ issue: 7, action: 'changed' }],
      },
    ])
    expect(labels.get(7)).toEqual(['unrelated', 'openspec-apply-done'])
    expect((await readMonitorRecord(mergedState.root, 5))?.mergedAt).toBe(
      '2026-01-01T03:00:00.000Z',
    )
    expect((await readMonitorRecord(mergedState.root, 5))?.closedAt ?? undefined).toBeUndefined()

    const closedState = await harness()
    let edits = 0
    const closedGh = new Stub((command, args) => {
      if (command !== 'gh') return ok()
      if (args[0] === 'pr' && args[1] === 'list') return ok('[]')
      if (args[0] === 'pr' && args[1] === 'view') {
        return ok(
          JSON.stringify({
            state: 'CLOSED',
            headRefName: 'automation/impl/auth',
            body: 'Refs #7\n',
          }),
        )
      }
      if (args[0] === 'issue' && args[1] === 'edit') edits += 1
      return ok()
    })
    await writeMonitorRecord(closedState.root, 5, { processedReviews: [5] })
    const closedTool = buildMonitorTool({
      resolveRoot: () => closedState.root,
      gh: closedGh,
      git: closedState.git,
      token: () => Promise.resolve('app-token'),
      api: closedState.api,
      receipts: () => closedState.receipts,
      reviews: () => closedState.reviews,
      readConfig: () => ({
        ...parseBacklogConfig(undefined, closedState.root),
        repository: 'owner/repo',
      }),
      now: () => NOW,
    })
    const closed = (await closedTool.execute({ action: 'scan' }, EXEC)) as {
      trackedReconciled: Array<Record<string, unknown>>
    }
    expect(closed.trackedReconciled).toEqual([{ pullRequest: 5, state: 'CLOSED' }])
    expect(edits).toBe(0)
    expect((await readMonitorRecord(closedState.root, 5))?.closedAt).toBeDefined()
  })

  it('routes owner remarks to the original issue session and records the confirmed thread reply binding', async () => {
    const ownerComment = {
      id: 901,
      user: { login: 'owner' },
      created_at: '2026-01-01T02:00:00.000Z',
      body: 'please adjust the retry',
    }
    const remark = outstandingRemarks(
      entry({
        comments: [
          {
            id: 901,
            login: 'owner',
            createdAt: '2026-01-01T02:00:00.000Z',
            body: 'please adjust the retry',
          },
        ],
      }),
      IDENTITY,
    )[0]
    if (remark === undefined) throw new Error('missing remark')
    const current = await harness({
      body: 'Refs #7\n',
      comments: [
        ownerComment,
        {
          id: 902,
          in_reply_to_id: 901,
          user: { login: IDENTITY.appLogin },
          created_at: '2026-01-01T02:05:00.000Z',
          body: `Adjusted in the retry.\n\n${replyMarker(remark)}`,
        },
      ],
    })
    await writeIssueBinding(current.root, {
      version: 1,
      repository: 'owner/repo',
      issue: 7,
      checkout: current.root,
      taskId: 'task-7',
      sessionId: 'session-7',
      status: 'active',
      change: 'auth',
      participation: 'label-driven',
      stageHistory: [],
      deliveries: [],
      pendingWrites: [],
      replies: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })
    const prompts: Array<{ sessionId: string; text: string }> = []
    const tool = buildMonitorTool({
      resolveRoot: () => current.root,
      gh: current.gh,
      git: current.git,
      token: () => Promise.resolve('app-token'),
      api: current.api,
      receipts: () => current.receipts,
      reviews: () => current.reviews,
      readConfig: () => ({
        ...parseBacklogConfig(undefined, current.root),
        repository: 'owner/repo',
      }),
      now: () => NOW,
      sessions: () => ({
        prompt: (request) => {
          prompts.push({
            sessionId: request.sessionId,
            text: request.content[0]?.text ?? '',
          })
          return Promise.resolve({ accepted: true })
        },
      }),
    })
    const scanned = (await tool.execute({ action: 'scan' }, EXEC)) as {
      remarkDeliveries: Array<Record<string, unknown>>
    }
    expect(scanned.remarkDeliveries).toMatchObject([
      { pullRequest: 5, issue: 7, remarkId: 'comment:901', status: 'confirmed' },
    ])
    expect(prompts).toHaveLength(1)
    expect(prompts[0]?.sessionId).toBe('session-7')
    expect(prompts[0]?.text).toContain('please adjust the retry')
    const confirmed = (await tool.execute({ action: 'confirm-reply', pullRequest: 5 }, EXEC)) as {
      ok: boolean
      confirmed: string[]
    }
    expect(confirmed).toMatchObject({ ok: true, confirmed: ['comment:901'] })
    const binding = await readIssueBinding(current.root, 7)
    expect(binding?.replies).toEqual([{ threadId: '901', appReplyId: '902' }])
    expect((await readMonitorRecord(current.root, 5))?.processedRemarks?.['comment:901']).toBe(
      remark.revision,
    )
  })

  it('refuses a merge when repository protection invalidates H1 and reports it without bypass', async () => {
    const current = await harness({
      mergeFailure: 'required approving review is missing',
      body: 'Refs #7\n',
      reviews: [
        {
          id: 5,
          user: { login: 'owner' },
          state: 'APPROVED',
          commit_id: BEFORE,
          submitted_at: APPROVED_AT,
        },
      ],
    })
    await writePresentation(current.root, 5, {
      headSha: BEFORE,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await writeApproval(current.root, 5, {
      reviewId: 5,
      commitSha: BEFORE,
      approvedAt: APPROVED_AT,
    })
    await writeMonitorRecord(current.root, 5, {
      processedReviews: [5],
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: BEFORE,
        h2: HEAD,
        verified: true as const,
        archivedAt: APPROVED_AT,
      },
    })
    addArchiveProof(current.git, BEFORE, HEAD)
    const result = (await current.tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)) as {
      ok: boolean
      reason?: string
    }
    expect(result.ok).toBe(false)
    expect(result.reason).toMatch(/incompatible repository protection/u)
    expect(result.reason).toMatch(/did not bypass/u)
    expect(current.gh.calls.some((call) => call.args.some((arg) => /force/.test(arg)))).toBe(false)
  })

  it('refuses to merge an archive head whose git ancestry is not exactly H1 to H2', async () => {
    const current = await harness({
      headRefOid: NEXT,
      body: 'Refs #7\n',
      reviews: [
        {
          id: 5,
          user: { login: 'owner' },
          state: 'APPROVED',
          commit_id: HEAD,
          submitted_at: APPROVED_AT,
        },
      ],
    })
    await writePresentation(current.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await writeApproval(current.root, 5, {
      reviewId: 5,
      commitSha: HEAD,
      approvedAt: APPROVED_AT,
    })
    await writeMonitorRecord(current.root, 5, {
      processedReviews: [5],
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: HEAD,
        h2: NEXT,
        verified: true as const,
        archivedAt: APPROVED_AT,
      },
    })
    const tool = buildMonitorTool({
      resolveRoot: () => current.root,
      gh: current.gh,
      git: new Stub((command, args) =>
        command === 'git' && args[0] === 'worktree' && args[1] === 'list'
          ? worktreeListing(current.root)
          : command === 'git' && args[0] === 'rev-list'
            ? ok(`${NEXT} ${HEAD} ${'e'.repeat(40)}\n`)
            : ok(),
      ),
      token: () => Promise.resolve('app-token'),
      api: current.api,
      receipts: () => current.receipts,
      reviews: () => current.reviews,
      readConfig: () => ({
        ...parseBacklogConfig(undefined, current.root),
        repository: 'owner/repo',
      }),
      now: () => NOW,
    })
    const result = (await tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)) as {
      ok: boolean
      reason?: string
    }
    expect(result.ok).toBe(false)
    expect(result.reason).toMatch(/exact archive-only successor/u)
    expect(current.gh.calls.some((call) => call.args[0] === 'pr' && call.args[1] === 'merge')).toBe(
      false,
    )
  })

  it('counts reruns of one workflow independently, resets on recovery, and escalates a later incident once', async () => {
    const failedChecks = [
      {
        name: 'ci',
        status: 'completed',
        conclusion: 'failure',
        head_sha: HEAD,
        check_suite: { id: 42 },
        run_attempt: 1,
      },
    ]
    const current = await harness({ checks: failedChecks })
    await writePresentation(current.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await current.tool.execute({ action: 'scan' }, EXEC)
    const firstCheck = failedChecks[0]
    if (firstCheck === undefined) throw new Error('missing check')
    failedChecks[0] = { ...firstCheck, run_attempt: 2 }
    await current.tool.execute({ action: 'scan' }, EXEC)
    expect((await readMonitorRecord(current.root, 5))?.failures).toBe(2)
    // Recovery clears the consecutive failure count and lets a later incident escalate again.
    failedChecks.splice(0, 1, {
      name: 'ci',
      status: 'completed',
      conclusion: 'success',
      head_sha: HEAD,
      check_suite: { id: 42 },
      run_attempt: 2,
    } as never)
    await current.tool.execute({ action: 'scan' }, EXEC)
    const recovered = await readMonitorRecord(current.root, 5)
    expect(recovered?.failures).toBe(0)
    expect(recovered?.escalatedAt).toBeUndefined()
    failedChecks[0] = { ...firstCheck, run_attempt: 3 }
    await current.tool.execute({ action: 'scan' }, EXEC)
    expect((await readMonitorRecord(current.root, 5))?.failures).toBe(1)
    failedChecks[0] = { ...firstCheck, run_attempt: 4 }
    const later = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(later.decisions[0]?.action).toBe('escalate')
  })

  it('routes a shared-change remark to one responsible coordinator session while keeping separate bindings', async () => {
    const current = await harness({
      body: 'Refs #7\nRefs #8\n',
      comments: [
        {
          id: 911,
          user: { login: 'owner' },
          created_at: '2026-01-01T02:00:00.000Z',
          body: 'shared change remark',
        },
      ],
    })
    const binding = (issue: number, sessionId: string) => ({
      version: 1 as const,
      repository: 'owner/repo',
      issue,
      checkout: current.root,
      taskId: `task-${String(issue)}`,
      sessionId,
      status: 'active' as const,
      change: 'auth',
      coordinator: 'session-7',
      participation: 'label-driven',
      stageHistory: [],
      deliveries: [],
      pendingWrites: [],
      replies: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })
    await writeIssueBinding(current.root, binding(7, 'session-7'))
    await writeIssueBinding(current.root, binding(8, 'session-8'))
    const prompts: Array<{ sessionId: string; text: string }> = []
    const tool = buildMonitorTool({
      resolveRoot: () => current.root,
      gh: current.gh,
      git: current.git,
      token: () => Promise.resolve('app-token'),
      api: current.api,
      receipts: () => current.receipts,
      reviews: () => current.reviews,
      readConfig: () => ({
        ...parseBacklogConfig(undefined, current.root),
        repository: 'owner/repo',
      }),
      now: () => NOW,
      sessions: () => ({
        prompt: (request) => {
          prompts.push({
            sessionId: request.sessionId,
            text: request.content[0]?.text ?? '',
          })
          return Promise.resolve({ accepted: true })
        },
      }),
    })
    const scanned = (await tool.execute({ action: 'scan' }, EXEC)) as {
      remarkDeliveries: Array<Record<string, unknown>>
    }
    expect(scanned.remarkDeliveries).toHaveLength(1)
    expect(scanned.remarkDeliveries[0]).toMatchObject({ issue: 7, remarkId: 'comment:911' })
    expect(prompts).toHaveLength(1)
    expect(prompts[0]?.sessionId).toBe('session-7')
    expect((await readIssueBinding(current.root, 7))?.deliveries).toHaveLength(1)
    expect((await readIssueBinding(current.root, 8))?.deliveries).toHaveLength(0)
    expect((await readIssueBinding(current.root, 8))?.coordinator).toBe('session-7')
  })

  it('delivers a confirmed shared-change reply outcome to the other participating session', async () => {
    const remark = outstandingRemarks(
      entry({
        comments: [
          {
            id: 911,
            login: 'owner',
            createdAt: '2026-01-01T02:00:00.000Z',
            body: 'shared change remark',
          },
        ],
      }),
      IDENTITY,
    )[0]
    if (remark === undefined) throw new Error('missing remark')
    const current = await harness({
      body: 'Refs #7\nRefs #8\n',
      comments: [
        {
          id: 911,
          user: { login: 'owner' },
          created_at: '2026-01-01T02:00:00.000Z',
          body: 'shared change remark',
        },
        {
          id: 912,
          in_reply_to_id: 911,
          user: { login: IDENTITY.appLogin },
          created_at: '2026-01-01T02:05:00.000Z',
          body: `Adjusted the shared plan.\n\n${replyMarker(remark)}`,
        },
      ],
    })
    const binding = (issue: number, sessionId: string) => ({
      version: 1 as const,
      repository: 'owner/repo',
      issue,
      checkout: current.root,
      taskId: `task-${String(issue)}`,
      sessionId,
      status: 'active' as const,
      change: 'auth',
      coordinator: 'session-7',
      participation: 'label-driven',
      stageHistory: [],
      deliveries: [],
      pendingWrites: [],
      replies: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })
    await writeIssueBinding(current.root, binding(7, 'session-7'))
    await writeIssueBinding(current.root, binding(8, 'session-8'))
    const prompts: Array<{ sessionId: string; text: string }> = []
    const tool = buildMonitorTool({
      resolveRoot: () => current.root,
      gh: current.gh,
      git: current.git,
      token: () => Promise.resolve('app-token'),
      api: current.api,
      receipts: () => current.receipts,
      reviews: () => current.reviews,
      readConfig: () => ({
        ...parseBacklogConfig(undefined, current.root),
        repository: 'owner/repo',
      }),
      now: () => NOW,
      sessions: () => ({
        prompt: (request) => {
          prompts.push({
            sessionId: request.sessionId,
            text: request.content[0]?.text ?? '',
          })
          return Promise.resolve({ accepted: true })
        },
      }),
    })
    await tool.execute({ action: 'scan' }, EXEC)
    expect(prompts.map((entry) => entry.sessionId)).toEqual(['session-7'])
    const confirmed = (await tool.execute({ action: 'confirm-reply', pullRequest: 5 }, EXEC)) as {
      ok: boolean
      confirmed: string[]
    }
    expect(confirmed).toMatchObject({ ok: true, confirmed: ['comment:911'] })
    expect(prompts.map((entry) => entry.sessionId)).toEqual(['session-7', 'session-8'])
    expect(prompts[1]?.text).toContain('Adjusted the shared plan.')
    expect((await readIssueBinding(current.root, 8))?.deliveries).toHaveLength(1)
    const replay = (await tool.execute({ action: 'confirm-reply', pullRequest: 5 }, EXEC)) as {
      ok: boolean
      confirmed: string[]
    }
    expect(replay).toMatchObject({ ok: true, confirmed: [] })
    expect(prompts).toHaveLength(2)
  })

  it('leaves readiness labels pending after a failed merge or unconfirmed merged plan on the target', async () => {
    const failed = await harness({
      headRefName: 'automation/change/auth',
      mergeFailure: 'server error 500',
    })
    await writePresentation(failed.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await writeApproval(failed.root, 5, {
      reviewId: 5,
      commitSha: HEAD,
      approvedAt: APPROVED_AT,
    })
    await writeMonitorRecord(failed.root, 5, { processedReviews: [5] })
    await expect(failed.tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)).rejects.toThrow(
      /could not be merged: server error 500/u,
    )
    expect(
      failed.gh.calls.some((call) => call.args[0] === 'issue' && call.args[1] === 'edit'),
    ).toBe(false)
    expect((await readMonitorRecord(failed.root, 5))?.mergedAt).toBeUndefined()

    const pending = await harness({ headRefName: 'automation/change/auth' })
    await writePresentation(pending.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await writeApproval(pending.root, 5, {
      reviewId: 5,
      commitSha: HEAD,
      approvedAt: APPROVED_AT,
    })
    await writeMonitorRecord(pending.root, 5, { processedReviews: [5] })
    const tool = buildMonitorTool({
      resolveRoot: () => pending.root,
      gh: pending.gh,
      git: new Stub((command, args) =>
        command === 'git' && args[0] === 'worktree' && args[1] === 'list'
          ? worktreeListing(pending.root)
          : command === 'git' && args[0] === 'cat-file'
            ? { exitCode: 1, stdout: '', stderr: 'missing' }
            : ok(),
      ),
      token: () => Promise.resolve('app-token'),
      api: pending.api,
      receipts: () => pending.receipts,
      reviews: () => pending.reviews,
      readConfig: () => ({
        ...parseBacklogConfig(undefined, pending.root),
        repository: 'owner/repo',
      }),
      now: () => NOW,
    })
    const result = (await tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)) as {
      ok: boolean
      reason?: string
    }
    expect(result.ok).toBe(false)
    expect(result.reason).toMatch(/readiness labels stay pending/u)
    expect(
      pending.gh.calls.some((call) => call.args[0] === 'issue' && call.args[1] === 'edit'),
    ).toBe(false)
  })
})

describe('monitor decisions', () => {
  it('signs once, then merges a proposal only with the approved head and green checks', () => {
    expect(plan()?.action).toBe('approve')
    expect(
      plan({
        monitor: { processedReviews: [5] },
        approval: { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT },
      })?.action,
    ).toBe('merge')
    expect(
      plan({
        checks: [{ name: 'ci', status: 'completed', conclusion: 'failure' }],
        monitor: { processedReviews: [5] },
        approval: { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT },
      })?.action,
    ).toBe('wait')
  })

  it('never merges an unknown branch prefix', () => {
    const decision = plan({
      pullRequest: { ...entry().pullRequest, headRefName: 'feature/foreign' },
      monitor: { processedReviews: [5] },
      approval: { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT },
    })
    expect(decision?.kind).toBe('unknown')
    expect(decision?.action).toBe('ignore')
  })

  it('waits for the archive receipt before archiving and blocks an unapproved archive head', () => {
    const readyStatus = {
      readiness: { ready: true, state: 'ready', detail: '', remedy: '' },
      state: 'ready' as const,
    }
    const implementation = (overrides: Partial<MonitorEntry> = {}) =>
      plan({
        pullRequest: { ...entry().pullRequest, headRefName: 'automation/impl/auth' },
        monitor: { processedReviews: [5], failures: 0 },
        approval: { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT },
        integration: true,
        integrationStatus: readyStatus,
        ...overrides,
      })
    expect(implementation()?.action).toBe('archive')
    expect(implementation({ integration: false, integrationStatus: readyStatus })?.action).toBe(
      'review',
    )
    expect(implementation({ integration: false })?.action).toBe('review')
    expect(implementation({ integration: true, integrationStatus: undefined })?.action).toBe('wait')
    expect(implementation({ receipt: 'mismatch' })?.action).toBe('wait')
    expect(implementation({ receipt: 'mismatch', monitor: undefined })?.action).toBe('approve')
    const awaitingH2 = plan({
      pullRequest: {
        ...entry().pullRequest,
        headRefName: 'automation/impl/auth',
        headRefOid: HEAD,
      },
      reviews: [
        {
          id: 5,
          login: 'owner',
          state: 'APPROVED',
          commitId: BEFORE,
          submittedAt: APPROVED_AT,
        },
      ],
      presentation: { headSha: BEFORE, presentedAt: PRESENTED_AT, commentId: 1 },
      monitor: {
        processedReviews: [5],
        archive: {
          change: 'auth',
          pullRequest: 5,
          h1: BEFORE,
          h2: HEAD,
          verified: true as const,
          archivedAt: new Date(NOW).toISOString(),
        },
      },
      approval: { reviewId: 5, commitSha: BEFORE, approvedAt: APPROVED_AT },
    })
    expect(awaitingH2?.action).toBe('merge')
    const unapprovedH2 = plan({
      pullRequest: { ...entry().pullRequest, headRefName: 'automation/impl/auth' },
      reviews: [],
      monitor: {
        archive: {
          change: 'auth',
          pullRequest: 5,
          h1: BEFORE,
          h2: HEAD,
          verified: true as const,
          archivedAt: new Date(NOW).toISOString(),
        },
      },
    })
    expect(unapprovedH2?.action).toBe('unarchive')
  })

  it('starts the integration review for a recorded H1 and never waits for a start nobody does', () => {
    const approved = {
      pullRequest: { ...entry().pullRequest, headRefName: 'automation/impl/auth' },
      monitor: { processedReviews: [5], failures: 0 },
      approval: { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT },
    }
    expect(
      plan({
        ...approved,
        integration: false,
        integrationStatus: {
          readiness: { ready: true, state: 'ready', detail: '', remedy: '' },
          state: 'ready',
        },
      })?.action,
    ).toBe('review')
    expect(plan({ ...approved, integration: false })?.action).toBe('wait')
    expect(
      plan({
        ...approved,
        integration: true,
        integrationStatus: {
          readiness: { ready: true, state: 'ready', detail: '', remedy: '' },
          state: 'ready',
        },
      })?.action,
    ).toBe('archive')
  })

  it('does not update for a remark that the approval or the archive already processed', () => {
    const oldRemark = {
      id: 9,
      login: 'owner',
      state: 'CHANGES_REQUESTED' as const,
      commitId: HEAD,
      submittedAt: '2026-01-01T02:00:00.000Z',
      body: 'please fix this',
    }
    const implementation = {
      pullRequest: { ...entry().pullRequest, headRefName: 'automation/impl/auth' },
      reviews: [...entry().reviews, oldRemark],
    }
    const oldRevision = outstandingRemarks(entry(implementation), IDENTITY).find(
      (remark) => remark.id === 'review:9',
    )?.revision
    if (oldRevision === undefined) throw new Error('missing old remark revision')
    // Without a processing boundary the old remark asks for another update.
    expect(plan(implementation)?.action).toBe('update')
    expect(
      plan({
        ...implementation,
        monitor: {
          processedReviews: [5],
          processedRemarks: { 'review:9': oldRevision },
        },
        integration: true,
        approval: { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT },
      })?.action,
    ).toBe('wait')
    // The reviewer's archive sequence: a 09:15 remark, H1 approved, the archive
    // at 09:50. The archived H2 keeps the H1 approval and does not update for
    // the already handled pre-archive remark.
    expect(
      plan({
        pullRequest: {
          ...entry().pullRequest,
          headRefName: 'automation/impl/auth',
          headRefOid: NEXT,
        },
        reviews: [
          {
            id: 5,
            login: 'owner',
            state: 'APPROVED',
            commitId: HEAD,
            submittedAt: '2026-01-01T09:30:00.000Z',
          },
          { ...oldRemark, commitId: NEXT, submittedAt: '2026-01-01T09:15:00.000Z' },
        ],
        presentation: {
          headSha: HEAD,
          presentedAt: '2026-01-01T09:00:00.000Z',
          commentId: 1,
        },
        approval: {
          reviewId: 5,
          commitSha: HEAD,
          approvedAt: '2026-01-01T09:30:00.000Z',
        },
        monitor: {
          processedReviews: [5],
          processedRemarks: {
            'review:9':
              outstandingRemarks(
                entry({
                  reviews: [
                    { ...oldRemark, commitId: NEXT, submittedAt: '2026-01-01T09:15:00.000Z' },
                  ],
                }),
                IDENTITY,
              ).find((remark) => remark.id === 'review:9')?.revision ?? '',
          },
          archive: {
            change: 'auth',
            pullRequest: 5,
            h1: HEAD,
            h2: NEXT,
            verified: true as const,
            archivedAt: '2026-01-01T09:50:00.000Z',
          },
          remarksProcessedAt: '2026-01-01T09:50:00.000Z',
        },
      })?.action,
    ).toBe('merge')
  })

  it('unarchives a late remark and updates a conflicting branch', () => {
    const archive = {
      change: 'auth',
      pullRequest: 5,
      h1: HEAD,
      h2: HEAD,
      verified: true as const,
      archivedAt: '2026-01-01T01:30:00.000Z',
    }
    const late = plan({
      pullRequest: { ...entry().pullRequest, headRefName: 'automation/impl/auth' },
      reviews: [
        {
          id: 9,
          login: 'owner',
          state: 'CHANGES_REQUESTED',
          commitId: HEAD,
          submittedAt: '2026-01-01T02:00:00.000Z',
        },
      ],
      monitor: { archive },
    })
    expect(late?.action).toBe('unarchive')
    expect(
      plan({ pullRequest: { ...entry().pullRequest, mergeable: 'CONFLICTING' } })?.action,
    ).toBe('update')
  })

  it('unarchives a post-archive implementation edit even when an integration PASS is reported', () => {
    const edited = 'c'.repeat(40)
    const decision = plan({
      pullRequest: {
        ...entry().pullRequest,
        headRefName: 'automation/impl/auth',
        headRefOid: edited,
      },
      presentation: { headSha: edited, presentedAt: PRESENTED_AT, commentId: 2 },
      reviews: [
        {
          id: 5,
          login: 'owner',
          state: 'APPROVED',
          commitId: edited,
          submittedAt: APPROVED_AT,
        },
      ],
      monitor: {
        processedReviews: [5],
        archive: {
          change: 'auth',
          pullRequest: 5,
          h1: HEAD,
          h2: NEXT,
          verified: true as const,
          archivedAt: '2026-01-01T00:30:00.000Z',
        },
      },
      integration: true,
      integrationStatus: {
        readiness: { ready: false, state: 'incomplete', detail: 'change not active', remedy: '' },
        state: 'ready',
      },
    })
    expect(decision?.action).toBe('unarchive')
  })

  it('escalates a stall or a repeated failure once', () => {
    const red = [{ name: 'ci', status: 'completed', conclusion: 'failure' as const }]
    expect(plan({ checks: red, monitor: { failures: 1 } })?.action).toBe('wait')
    expect(plan({ checks: red, monitor: { failures: 2 } })?.action).toBe('escalate')
    expect(
      plan({ checks: red, monitor: { failures: 2, escalatedAt: new Date(NOW).toISOString() } })
        ?.action,
    ).toBe('wait')
    expect(
      plan({
        checks: red,
        monitor: { failures: 2, checkNotificationAt: new Date(NOW).toISOString() },
      })?.action,
    ).toBe('wait')
    const stalled = plan(
      { reviews: [] },
      { created: Date.parse(PRESENTED_AT) + 25 * 60 * 60 * 1000 },
    )
    expect(stalled?.action).toBe('escalate')
    expect(stalled?.notice).toBe('stall')
    expect(
      plan(
        { reviews: [], monitor: { stallEscalatedAt: new Date(NOW).toISOString() } },
        { created: Date.parse(PRESENTED_AT) + 25 * 60 * 60 * 1000 },
      )?.action,
    ).toBe('wait')
  })

  it('maps checks and coverage without a verdict of its own', () => {
    expect(monitorChecksGreen(greenChecks())).toBe(true)
    expect(monitorChecksGreen([])).toBe(false)
    expect(monitorChecksGreen([{ name: 'ci', status: 'in_progress', conclusion: null }])).toBe(
      false,
    )
  })
})

// ---------------------------------------------------------------------------
// Write actions
// ---------------------------------------------------------------------------

interface Harness {
  readonly root: string
  readonly api: Api
  readonly gh: Stub
  readonly git: Stub
  readonly receipts: AutomationReceiptApi & { readonly issued: unknown[] }
  readonly reviews: ReviewStatusApi
  readonly tool: ReturnType<typeof buildMonitorTool>
}

async function harness(
  options: {
    readonly checks?: unknown
    readonly reviews?: unknown
    readonly comments?: unknown
    /** The owner's inline code review comments on the pull request. */
    readonly reviewComments?: unknown
    readonly headRefName?: string
    readonly headRefOid?: string
    /** A head the test can move, for a branch the automation pushed again. */
    readonly headHolder?: { value: string }
    /** A clock the test can move, for a remark that arrives after an update. */
    readonly nowHolder?: { value: number }
    readonly author?: string
    readonly headRepositoryOwner?: string
    readonly mergeable?: string
    /** A mergeable flag the test can move, for a branch a base merge repaired. */
    readonly mergeableHolder?: { value: string }
    readonly baseRefOid?: string
    readonly body?: string
    readonly mergeFailure?: string
    /** Whether the workflows receipt check accepts the current head. */
    readonly receiptVerified?: boolean
    readonly mergeGate?: MergeGateApi
    /** A page-aware read override; the rest of the GitHub reads keep their defaults. */
    readonly apiHandler?: (
      method: string,
      path: string,
    ) => { readonly status: number; readonly data: unknown } | undefined
  } = {},
): Promise<Harness> {
  const root = await tempRoot()
  await writeIdentity(root, {
    appLogin: IDENTITY.appLogin,
    appAccountId: IDENTITY.appAccountId,
    ownerLogin: IDENTITY.ownerLogin,
    monitorLogin: IDENTITY.appLogin,
  })
  const api = new Api((method, path) => {
    const override = options.apiHandler?.(method, path)
    if (override !== undefined) return override
    if (method === 'GET' && path.includes('/reviews')) {
      return {
        status: 200,
        data: options.reviews ?? [
          {
            id: 5,
            user: { login: 'owner' },
            state: 'APPROVED',
            commit_id: HEAD,
            submitted_at: APPROVED_AT,
          },
        ],
      }
    }
    if (method === 'GET' && path.includes('/issues/') && path.includes('/comments')) {
      return { status: 200, data: options.comments ?? [] }
    }
    if (method === 'GET' && path.includes('/pulls/') && path.includes('/comments')) {
      return { status: 200, data: options.reviewComments ?? [] }
    }
    if (method === 'GET' && path.includes('/check-runs')) {
      return { status: 200, data: { check_runs: options.checks ?? greenChecks() } }
    }
    if (method === 'GET' && path.includes('/issues/events')) {
      return { status: 200, data: [] }
    }
    const issueView = /\/issues\/(\d+)$/u.exec(path)
    if (method === 'GET' && issueView?.[1] !== undefined) {
      const issue = Number(issueView[1])
      return {
        status: 200,
        data: {
          number: issue,
          state: 'OPEN',
          labels: (labels.get(issue) ?? []).map((name) => ({ name })),
        },
      }
    }
    if (method === 'POST' && path.includes('/comments')) {
      return { status: 201, data: { id: 71 } }
    }
    return { status: 404, data: {} }
  })
  const labels = new Map<number, string[]>()
  const gh = new Stub((command, args) => {
    if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') {
      return ok(
        JSON.stringify([
          {
            number: 5,
            headRefName: options.headRefName ?? 'automation/impl/auth',
            headRefOid: options.headHolder?.value ?? options.headRefOid ?? HEAD,
            baseRefName: 'main',
            ...(options.baseRefOid === undefined ? {} : { baseRefOid: options.baseRefOid }),
            author: {
              login: options.author ?? IDENTITY.appLogin,
              id:
                options.author === undefined ||
                options.author === IDENTITY.appLogin ||
                options.author === 'app/dsh-agent'
                  ? IDENTITY.appAccountId
                  : 900,
              type:
                options.author === undefined ||
                options.author === IDENTITY.appLogin ||
                options.author === 'app/dsh-agent'
                  ? 'Bot'
                  : 'User',
            },
            headRepositoryOwner: { login: options.headRepositoryOwner ?? 'owner' },
            headRepository: { nameWithOwner: `${options.headRepositoryOwner ?? 'owner'}/repo` },
            baseRepository: { nameWithOwner: 'owner/repo' },
            mergeable: options.mergeableHolder?.value ?? options.mergeable ?? 'MERGEABLE',
            body: options.body ?? 'Refs #7\n',
          },
        ]),
      )
    }
    if (command === 'gh' && args[0] === 'pr' && args[1] === 'view') {
      if (args.includes('headRefName,headRefOid,baseRefName,baseRefOid,state')) {
        return ok(
          JSON.stringify({
            headRefName: options.headRefName ?? 'automation/impl/auth',
            headRefOid: options.headHolder?.value ?? options.headRefOid ?? HEAD,
            baseRefName: 'main',
            baseRefOid: HEAD,
            state: 'OPEN',
          }),
        )
      }
      return ok(
        JSON.stringify({
          number: 5,
          state: 'MERGED',
          mergedAt: '2026-01-01T03:00:00.000Z',
          headRefName: options.headRefName ?? 'automation/impl/auth',
          headRefOid: options.headHolder?.value ?? options.headRefOid ?? HEAD,
          baseRefName: 'main',
          baseRefOid: NEXT,
          mergeCommit: { oid: NEXT },
          author: {
            login: options.author ?? IDENTITY.appLogin,
            id: IDENTITY.appAccountId,
            type: 'Bot',
          },
          headRepository: { nameWithOwner: 'owner/repo' },
          baseRepository: { nameWithOwner: 'owner/repo' },
          body: options.body ?? 'Refs #7\n',
        }),
      )
    }
    if (command === 'gh' && args[0] === 'pr' && args[1] === 'merge') {
      return options.mergeFailure === undefined
        ? ok()
        : { exitCode: 1, stdout: '', stderr: options.mergeFailure }
    }
    if (command === 'gh' && args[0] === 'issue' && args[1] === 'view') {
      const issue = Number(args[2])
      return ok(
        JSON.stringify({
          number: issue,
          state: 'OPEN',
          labels: (labels.get(issue) ?? []).map((name) => ({ name })),
        }),
      )
    }
    if (command === 'gh' && args[0] === 'issue' && args[1] === 'edit') {
      const issue = Number(args[2])
      const current = labels.get(issue) ?? []
      for (let index = 0; index < args.length; index += 1) {
        if (args[index] === '--add-label') {
          const label = args[index + 1] ?? ''
          if (label !== '' && !current.includes(label)) current.push(label)
        }
        if (args[index] === '--remove-label') {
          const label = args[index + 1] ?? ''
          const at = current.indexOf(label)
          if (at !== -1) current.splice(at, 1)
        }
      }
      labels.set(issue, current)
      return ok()
    }
    return ok()
  })
  const git = new Stub((command, args) => {
    if (command === 'git' && args[0] === 'worktree' && args[1] === 'list') {
      return worktreeListing(root)
    }
    if (command === 'git' && args[0] === 'remote' && args[1] === 'get-url') {
      return ok('https://github.com/owner/repo.git\n')
    }
    if (command === 'git' && args[0] === 'rev-list') return ok(`${HEAD} ${HEAD}\n`)
    if (command === 'git' && args[0] === 'rev-parse') {
      if (args[1] === '--abbrev-ref') return ok('automation/impl/auth\n')
      return ok(`${options.headHolder?.value ?? options.headRefOid ?? HEAD}\n`)
    }
    return ok()
  })
  const issued: unknown[] = []
  // A signature the Host signs then verifies, as the real service does.
  const receiptState = { verified: options.receiptVerified !== false }
  const receipts = {
    issued,
    verify: () =>
      Promise.resolve(
        receiptState.verified
          ? { ok: true as const, digest: 'a'.repeat(64), kind: 'adoption' }
          : {
              ok: false as const,
              reason: 'the signed receipt digest differs from the current whole-spec PASS digest',
            },
      ),
    planDigest: () => Promise.resolve('a'.repeat(64)),
    issue: (input: unknown) => {
      issued.push(input)
      receiptState.verified = true
      return Promise.resolve({ ok: true as const, digest: 'a'.repeat(64), kind: 'adoption' })
    },
  }
  const reviews: ReviewStatusApi = {
    summaries: () => Promise.resolve({}),
    integrationPass: () => Promise.resolve(true),
    integrationStatus: () =>
      Promise.resolve({
        readiness: { ready: true, state: 'ready', detail: '', remedy: '' },
        state: 'ready' as const,
      }),
  }
  const config = { ...parseBacklogConfig(undefined, root), repository: 'owner/repo' }
  const tool = buildMonitorTool({
    resolveRoot: () => root,
    gh,
    git,
    token: () => Promise.resolve('app-token'),
    api,
    receipts: () => receipts,
    reviews: () => reviews,
    mergeGate: () =>
      options.mergeGate ?? {
        authorize: () => Promise.resolve({ ok: true as const }),
        baseUpdate: () =>
          Promise.resolve({
            ok: true as const,
            head: options.headHolder?.value ?? options.headRefOid ?? HEAD,
            transition: 'no-op' as const,
          }),
      },
    readConfig: () => config,
    now: () => options.nowHolder?.value ?? NOW,
  })
  return { root, api, gh, git, receipts, reviews, tool }
}

const EXEC = { agent: { session: { header: { cwd: '' } } } } as unknown as Parameters<
  ReturnType<typeof buildMonitorTool>['execute']
>[1]

/** The `page` query the monitor asked for; every GitHub list is paged. */
function pageOf(path: string): number {
  const match = /[?&]page=(\d+)/u.exec(path)
  return match?.[1] === undefined ? 1 : Number(match[1])
}

describe('monitor write actions', () => {
  it('presents the head and records the comment id', async () => {
    const { api, tool } = await harness()
    const result = (await tool.execute({ action: 'present', pullRequest: 5 }, EXEC)) as {
      presented: { headSha: string; commentId?: number }
    }
    expect(result.presented).toMatchObject({ headSha: HEAD, commentId: 71 })
    expect(api.calls.some((call) => call.method === 'POST')).toBe(true)
  })

  it('records the owner approval and lets the Host sign the receipt', async () => {
    const { root, receipts, tool } = await harness({ receiptVerified: false })
    await writePresentation(root, 5, { headSha: HEAD, presentedAt: PRESENTED_AT, commentId: 1 })
    const result = (await tool.execute({ action: 'approve', pullRequest: 5 }, EXEC)) as {
      ok: boolean
      digest: string
    }
    if (!result.ok) throw new Error(JSON.stringify(result))
    expect(result.ok).toBe(true)
    expect(receipts.issued).toHaveLength(1)
    expect(receipts.issued[0]).toMatchObject({
      workspace: workspaceOf(root),
      change: 'auth',
      presentation: { headSha: HEAD },
      ownerLogin: 'owner',
      appLogin: 'dsh-agent[bot]',
    })
    expect(await readApproval(root, 5)).toMatchObject({ commitSha: HEAD, reviewId: 5 })
    expect((await readMonitorRecord(root, 5))?.processedReviews).toEqual([5])
  })

  it('scans the app pull request in the GitHub CLI login format and refuses a foreign author', async () => {
    const own = await harness({ author: 'app/dsh-agent' })
    const scannedOwn = (await own.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(scannedOwn.decisions[0]?.action).toBe('present')
    const foreign = await harness({ author: 'stranger' })
    const scannedForeign = (await foreign.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(scannedForeign.decisions[0]?.action).toBe('ignore')
  })

  it('scans an archived head without updating for an already processed remark', async () => {
    const current = await harness({
      headRefOid: NEXT,
      reviews: [
        {
          id: 5,
          user: { login: 'owner' },
          state: 'APPROVED',
          commit_id: HEAD,
          submitted_at: APPROVED_AT,
        },
        {
          id: 9,
          user: { login: 'owner' },
          state: 'CHANGES_REQUESTED',
          commit_id: NEXT,
          submitted_at: '2026-01-01T00:30:00.000Z',
          body: 'an old remark',
        },
      ],
    })
    await writePresentation(current.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await writeApproval(current.root, 5, {
      reviewId: 5,
      commitSha: HEAD,
      approvedAt: APPROVED_AT,
    })
    await writeMonitorRecord(current.root, 5, {
      processedReviews: [5],
      processedRemarks: {
        'review:9':
          outstandingRemarks(
            entry({
              reviews: [
                {
                  id: 9,
                  login: 'owner',
                  state: 'CHANGES_REQUESTED',
                  commitId: NEXT,
                  submittedAt: '2026-01-01T00:30:00.000Z',
                  body: 'an old remark',
                },
              ],
            }),
            IDENTITY,
          ).find((remark) => remark.id === 'review:9')?.revision ?? '',
      },
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: HEAD,
        h2: NEXT,
        verified: true as const,
        archivedAt: '2026-01-01T09:50:00.000Z',
      },
      remarksProcessedAt: '2026-01-01T09:50:00.000Z',
    })
    const scanned = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    // The pre-archive remark never re-triggers an update; the verified archive
    // head merges under the standing H1 approval.
    expect(scanned.decisions[0]?.action).toBe('merge')
  })

  it('returns the explicit integration-review start for a recorded H1', async () => {
    const current = await harness()
    await writePresentation(current.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    const approved = (await current.tool.execute({ action: 'approve', pullRequest: 5 }, EXEC)) as {
      ok: boolean
    }
    expect(approved.ok).toBe(true)
    // The archive needs a current integration PASS, and only this tool names the
    // explicit start that produces it.
    current.reviews.integrationPass = () => Promise.resolve(false)
    const scan = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(scan.decisions[0]?.action).toBe('review')
    const started = (await current.tool.execute({ action: 'review', pullRequest: 5 }, EXEC)) as {
      reviewStart?: { definition: string; change: string }
      command?: string
    }
    expect(started.reviewStart).toEqual({ definition: 'integration-review', change: 'auth' })
    expect(started.command).toContain('definitionId: "integration-review"')
    current.reviews.integrationPass = () => Promise.resolve(true)
    const after = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(after.decisions[0]?.action).toBe('archive')
  })

  it('fetches the live base and hands a remark to the agent instead of re-pushing the same head', async () => {
    const current = await harness({
      reviews: [
        {
          id: 9,
          user: { login: 'owner' },
          state: 'CHANGES_REQUESTED',
          commit_id: HEAD,
          submitted_at: '2026-01-01T02:00:00.000Z',
          body: 'rename the field',
        },
      ],
    })
    await writePresentation(current.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    const { acquireCheckoutLock } = await import('../src/host/state.ts')
    const lockGit = new Stub((command, args) =>
      command === 'git' && args[0] === 'rev-parse' ? ok('automation/impl/auth\n') : ok(),
    )
    await acquireCheckoutLock({
      root: current.root,
      job: 'monitor',
      runId: 'run-1',
      git: lockGit,
      ttlMs: 600_000,
      waitMs: 0,
      now: () => NOW,
    })
    const result = (await current.tool.execute(
      { action: 'update', pullRequest: 5, runId: 'run-1' },
      EXEC,
    )) as {
      ok: boolean
      unchanged?: boolean
      fixRequired?: boolean
      remark?: { body?: string }
    }
    expect(result).toMatchObject({ ok: true, unchanged: true, fixRequired: true })
    expect(result.remark?.body).toBe('rename the field')
    // The base is fetched live before the merge, and a no-op update pushes nothing.
    expect(
      current.git.calls.some(
        (call) => call.args[0] === 'fetch' && call.args.some((arg) => arg.startsWith('main:')),
      ),
    ).toBe(true)
    expect(current.git.calls.some((call) => call.args[0] === 'push')).toBe(false)
  })

  it('merges a proposal only after the presented head approval and green checks', async () => {
    const { root, gh, tool } = await harness({ headRefName: 'automation/change/auth' })
    await writePresentation(root, 5, { headSha: HEAD, presentedAt: PRESENTED_AT, commentId: 1 })
    // No approval yet: the merge refuses and gh merge is never called.
    expect(await tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)).toMatchObject({
      ok: false,
    })
    expect(gh.calls.some((call) => call.args[1] === 'merge')).toBe(false)
    await writeApproval(root, 5, { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT })
    await writeMonitorRecord(root, 5, { processedReviews: [5] })
    const merged = (await tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)) as {
      ok: boolean
    }
    expect(merged.ok).toBe(true)
    expect(gh.calls.some((call) => call.args[1] === 'merge' && call.args[2] === '5')).toBe(true)

    const red = await harness({
      headRefName: 'automation/change/auth',
      checks: [{ name: 'ci', status: 'completed', conclusion: 'failure' }],
    })
    await writePresentation(red.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await writeApproval(red.root, 5, {
      reviewId: 5,
      commitSha: HEAD,
      approvedAt: APPROVED_AT,
    })
    expect(await red.tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)).toMatchObject({
      ok: false,
    })
    expect(red.gh.calls.some((call) => call.args[1] === 'merge')).toBe(false)
  })

  it('merges the implementation archive commit from the standing H1 approval', async () => {
    const { root, gh, git, tool } = await harness({
      reviews: [
        {
          id: 5,
          user: { login: 'owner' },
          state: 'APPROVED',
          commit_id: BEFORE,
          submitted_at: APPROVED_AT,
        },
      ],
    })
    await writePresentation(root, 5, { headSha: BEFORE, presentedAt: PRESENTED_AT, commentId: 1 })
    await writeApproval(root, 5, { reviewId: 5, commitSha: BEFORE, approvedAt: APPROVED_AT })
    await writeMonitorRecord(root, 5, {
      processedReviews: [5],
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: BEFORE,
        h2: HEAD,
        verified: true as const,
        archivedAt: new Date(NOW).toISOString(),
      },
    })
    addArchiveProof(git, BEFORE, HEAD)
    const merged = (await tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)) as {
      ok: boolean
    }
    expect(merged.ok).toBe(true)
    const call = gh.calls.find((entry) => entry.args[1] === 'merge')
    expect(call?.args).toContain('--match-head-commit')
    expect(call?.args).toContain(HEAD)
    expect(call?.args).toContain('--merge')
  })

  it('never presents or separately approves the archive-only head', async () => {
    const current = await harness({ headRefOid: NEXT, body: 'Refs #7\n' })
    await writePresentation(current.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await writeApproval(current.root, 5, {
      reviewId: 5,
      commitSha: HEAD,
      approvedAt: APPROVED_AT,
    })
    await writeMonitorRecord(current.root, 5, {
      processedReviews: [5],
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: HEAD,
        h2: NEXT,
        archivedAt: new Date(NOW).toISOString(),
        reviewId: 5,
      },
    })
    const scanned = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string; reasons: string[] }>
    }
    expect(scanned.decisions[0]?.action).toBe('merge')
    expect(scanned.decisions[0]?.reasons.join(' ')).toMatch(/standing H1 approval/u)
    expect(await current.tool.execute({ action: 'present', pullRequest: 5 }, EXEC)).toMatchObject({
      ok: false,
    })
    expect(await current.tool.execute({ action: 'approve', pullRequest: 5 }, EXEC)).toMatchObject({
      ok: false,
    })
    expect(await readApproval(current.root, 5)).toMatchObject({
      reviewId: 5,
      commitSha: HEAD,
    })
    expect(current.receipts.issued).toHaveLength(0)
    expect(current.api.calls.some((call) => call.method === 'POST')).toBe(false)
  })

  it('updates a conflicting branch with a base merge and never a force-push', async () => {
    const conflictHarness = await harness({ mergeable: 'CONFLICTING' })
    await writePresentation(conflictHarness.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    const gitResponses = (command: string, args: readonly string[]) =>
      command === 'git' && args[0] === 'worktree' && args[1] === 'list'
        ? worktreeListing(conflictHarness.root)
        : command === 'git' && args[0] === 'merge'
          ? { exitCode: 1, stdout: '', stderr: 'conflict' }
          : command === 'git' && args[0] === 'rev-parse'
            ? ok(args[1] === '--abbrev-ref' ? 'automation/impl/auth\n' : `${HEAD}\n`)
            : command === 'git' && args[0] === 'remote' && args[1] === 'get-url'
              ? ok('https://github.com/owner/repo.git\n')
              : ok()
    const conflictGit = new Stub(gitResponses)
    const conflictTool = buildMonitorTool({
      resolveRoot: () => conflictHarness.root,
      gh: conflictHarness.gh,
      git: conflictGit,
      token: () => Promise.resolve('app-token'),
      api: conflictHarness.api,
      receipts: () => conflictHarness.receipts,
      reviews: () => conflictHarness.reviews,
      mergeGate: () => ({
        authorize: () => Promise.resolve({ ok: true as const }),
        baseUpdate: () =>
          Promise.resolve({
            ok: false as const,
            reason: 'the automatic merge conflicts with the base',
            conflict: { baseHead: NEXT, branchHead: HEAD },
          }),
      }),
      readConfig: () => ({
        ...parseBacklogConfig(undefined, conflictHarness.root),
        repository: 'owner/repo',
      }),
      now: () => NOW,
    })
    // The update path needs the run checkout lock.
    const { acquireCheckoutLock } = await import('../src/host/state.ts')
    const lockGit = new Stub((command, args) =>
      command === 'git' && args[0] === 'rev-parse' ? ok('automation/impl/auth\n') : ok(),
    )
    await acquireCheckoutLock({
      root: conflictHarness.root,
      job: 'monitor',
      runId: 'run-1',
      git: lockGit,
      ttlMs: 600_000,
      waitMs: 0,
      now: () => NOW,
    })
    const refused = (await conflictTool.execute(
      { action: 'update', pullRequest: 5, runId: 'run-1' },
      EXEC,
    )) as { ok: boolean; conflict?: boolean }
    expect(refused).toMatchObject({ ok: false, conflict: true })
    expect(
      conflictGit.calls.some((call) => call.args[0] === 'merge' && call.args[1] === '--abort'),
    ).toBe(false)
    expect(conflictGit.calls.some((call) => call.args[0] === 'push')).toBe(false)

    // An archived branch whose recorded h2 is stale updates and then carries the
    // new head, so the next decision is the owner's approval.
    await writeMonitorRecord(conflictHarness.root, 5, {
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: BEFORE,
        h2: HEAD,
        verified: true as const,
        archivedAt: new Date(NOW).toISOString(),
      },
    })
    let updatedHead = HEAD
    const updatedGit = new Stub((command, args) =>
      command === 'git' && args[0] === 'worktree' && args[1] === 'list'
        ? worktreeListing(conflictHarness.root)
        : command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref'
          ? ok('automation/impl/auth\n')
          : command === 'git' && args[0] === 'rev-parse'
            ? ok(`${updatedHead}\n`)
            : command === 'git' && args[0] === 'remote' && args[1] === 'get-url'
              ? ok('https://github.com/owner/repo.git\n')
              : ok(),
    )
    const updatedTool = buildMonitorTool({
      resolveRoot: () => conflictHarness.root,
      gh: conflictHarness.gh,
      git: updatedGit,
      token: () => Promise.resolve('app-token'),
      api: conflictHarness.api,
      receipts: () => conflictHarness.receipts,
      reviews: () => conflictHarness.reviews,
      mergeGate: () => ({
        authorize: () => Promise.resolve({ ok: true as const }),
        baseUpdate: () => {
          updatedHead = NEXT
          return Promise.resolve({ ok: true as const, head: NEXT, transition: 'updated' as const })
        },
      }),
      readConfig: () => ({
        ...parseBacklogConfig(undefined, conflictHarness.root),
        repository: 'owner/repo',
      }),
      now: () => NOW,
    })
    const updated = (await updatedTool.execute(
      { action: 'update', pullRequest: 5, runId: 'run-1' },
      EXEC,
    )) as { ok: boolean; head: string }
    expect(updated).toMatchObject({ ok: true, head: NEXT })
    expect(
      updatedGit.calls.some(
        (call) => call.args[0] === 'fetch' && call.args.some((arg) => arg.startsWith('main:')),
      ),
    ).toBe(true)
    // A base merge invalidates the archive authorization: H2 stays the
    // recorded archive commit and the new head is restored before re-review.
    const record = (await readMonitorRecord(conflictHarness.root, 5))?.archive
    expect(record?.h2).toBe(HEAD)
    expect(record?.branchHead).toBeUndefined()
    const push = updatedGit.calls.find((call) => call.args[0] === 'push')
    expect(push?.args[1]).toBe('https://github.com/owner/repo.git')
    expect(push?.args.join(' ')).not.toContain('--force')
  })

  it('reads every check page and refuses the merge for a failure on page two', async () => {
    const firstPage = Array.from({ length: 100 }, (_, index) => ({
      name: `check-${String(index)}`,
      status: 'completed',
      conclusion: 'success',
    }))
    const { root, gh, tool } = await harness({
      headRefName: 'automation/change/auth',
      apiHandler: (method, path) => {
        if (method !== 'GET' || !path.includes('/check-runs')) return undefined
        return {
          status: 200,
          data: {
            total_count: 101,
            check_runs:
              pageOf(path) === 1
                ? firstPage
                : [{ name: 'late', status: 'completed', conclusion: 'failure' }],
          },
        }
      },
    })
    await writePresentation(root, 5, { headSha: HEAD, presentedAt: PRESENTED_AT, commentId: 1 })
    await writeApproval(root, 5, { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT })
    await writeMonitorRecord(root, 5, { processedReviews: [5] })
    const merged = (await tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)) as {
      ok: boolean
      reason?: string
    }
    // The first page holds a hundred successes; the failing check on page two
    // still blocks the merge and `gh pr merge` never runs.
    expect(merged.ok).toBe(false)
    expect(merged.reason).toContain('a pull-request check is red')
    expect(gh.calls.some((call) => call.args[1] === 'merge')).toBe(false)
  })

  it('reads every review page and unarchives for the owner CHANGES_REQUESTED on page two', async () => {
    const others = Array.from({ length: 99 }, (_, index) => ({
      id: 1000 + index,
      user: { login: 'someone' },
      state: 'APPROVED',
      commit_id: HEAD,
      submitted_at: APPROVED_AT,
    }))
    const reviews = [
      {
        id: 5,
        user: { login: 'owner' },
        state: 'APPROVED',
        commit_id: HEAD,
        submitted_at: APPROVED_AT,
      },
      ...others,
      {
        id: 101,
        user: { login: 'owner' },
        state: 'CHANGES_REQUESTED',
        commit_id: HEAD,
        submitted_at: '2026-01-01T02:00:00.000Z',
        body: 'fix the handler before you merge',
      },
    ]
    const { root, gh, tool } = await harness({
      apiHandler: (method, path) => {
        if (method !== 'GET' || !path.includes('/reviews')) return undefined
        const page = pageOf(path)
        return { status: 200, data: reviews.slice((page - 1) * 100, page * 100) }
      },
    })
    await writePresentation(root, 5, { headSha: HEAD, presentedAt: PRESENTED_AT, commentId: 1 })
    await writeApproval(root, 5, { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT })
    await writeMonitorRecord(root, 5, {
      processedReviews: [5],
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: BEFORE,
        h2: HEAD,
        verified: true as const,
        archivedAt: '2026-01-01T00:30:00.000Z',
      },
    })
    const scanned = (await tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    // The first page holds the H1 approval; the 101st review is the owner's
    // changes-requested remark on page two, so the pending merge is cancelled.
    expect(scanned.decisions[0]?.action).toBe('unarchive')
    expect(await tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)).toMatchObject({
      ok: false,
    })
    expect(gh.calls.some((call) => call.args[1] === 'merge')).toBe(false)
  })

  it('cancels the H2 merge for a substantive COMMENTED owner review or an inline comment', async () => {
    const archive = {
      change: 'auth',
      pullRequest: 5,
      h1: BEFORE,
      h2: HEAD,
      verified: true as const,
      archivedAt: '2026-01-01T00:30:00.000Z',
    }
    const approved = {
      id: 5,
      user: { login: 'owner' },
      state: 'APPROVED',
      commit_id: BEFORE,
      submitted_at: APPROVED_AT,
    }
    const commented = (body: string) => ({
      id: 6,
      user: { login: 'owner' },
      state: 'COMMENTED',
      commit_id: HEAD,
      submitted_at: '2026-01-01T02:00:00.000Z',
      body,
    })
    const scenario = async (options: {
      readonly reviews?: unknown
      readonly reviewComments?: unknown
    }) => {
      const current = await harness(options)
      await writePresentation(current.root, 5, {
        headSha: BEFORE,
        presentedAt: PRESENTED_AT,
        commentId: 1,
      })
      await writeApproval(current.root, 5, {
        reviewId: 5,
        commitSha: BEFORE,
        approvedAt: APPROVED_AT,
      })
      await writeMonitorRecord(current.root, 5, { processedReviews: [5], archive })
      const scanned = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
        decisions: Array<{ action: string }>
      }
      return { current, scanned }
    }
    const remark = await scenario({
      reviews: [approved, commented('rename the field before the merge')],
    })
    expect(remark.scanned.decisions[0]?.action).toBe('unarchive')
    expect(
      await remark.current.tool.execute({ action: 'merge', pullRequest: 5 }, EXEC),
    ).toMatchObject({ ok: false })
    expect(remark.current.gh.calls.some((call) => call.args[1] === 'merge')).toBe(false)

    // A bare COMMENTED review carries its substance in the inline comments, so
    // the owner's code review comment is the remark that cancels the merge.
    const inline = await scenario({
      reviews: [approved, commented('')],
      reviewComments: [
        {
          id: 9,
          user: { login: 'owner' },
          created_at: '2026-01-01T02:00:00.000Z',
          body: 'this must not merge yet',
        },
      ],
    })
    expect(inline.scanned.decisions[0]?.action).toBe('unarchive')
    expect(
      await inline.current.tool.execute({ action: 'merge', pullRequest: 5 }, EXEC),
    ).toMatchObject({ ok: false })
    expect(inline.current.gh.calls.some((call) => call.args[1] === 'merge')).toBe(false)

    // An empty COMMENTED review with no inline comment is not a remark.
    const bare = await scenario({ reviews: [approved, commented('   ')] })
    expect(bare.scanned.decisions[0]?.action).toBe('merge')
  })

  it('keeps the archive commit immutable through a base merge and unarchives only its spec sync', async () => {
    const H1 = HEAD
    const H2 = NEXT
    const H3 = 'c'.repeat(40)
    const H4 = 'd'.repeat(40)
    // An in-memory git model: H2 is the archive commit's spec sync, and H3 is a
    // base merge that brings an independent `other` spec change from main.
    const patches = new Map([
      [
        `${H1} ${H2}`,
        'diff --git a/openspec/specs/auth/spec.md b/openspec/specs/auth/spec.md\n--- a/openspec/specs/auth/spec.md\n+++ b/openspec/specs/auth/spec.md\n@@ -1 +1 @@\n-auth before\n+auth archived\n',
      ],
      [
        `${H2} ${H1}`,
        'diff --git a/openspec/specs/auth/spec.md b/openspec/specs/auth/spec.md\n--- a/openspec/specs/auth/spec.md\n+++ b/openspec/specs/auth/spec.md\n@@ -1 +1 @@\n-auth archived\n+auth before\n',
      ],
      [
        `${H1} ${H3}`,
        'diff --git a/openspec/specs/auth/spec.md b/openspec/specs/auth/spec.md\n--- a/openspec/specs/auth/spec.md\n+++ b/openspec/specs/auth/spec.md\n@@ -1 +1 @@\n-auth before\n+auth archived\ndiff --git a/openspec/specs/other/spec.md b/openspec/specs/other/spec.md\n--- a/openspec/specs/other/spec.md\n+++ b/openspec/specs/other/spec.md\n@@ -1 +1 @@\n-other from main\n+other from the base merge\n',
      ],
    ])
    const applied: string[] = []
    let head = H2
    const changeFiles: Readonly<Record<string, string>> = {
      'openspec/changes/auth/proposal.md': 'Fixes #7\n',
      'openspec/changes/auth/specs/auth/spec.md':
        '## ADDED Requirements\n\n### Requirement: Auth\n\nThe system SHALL authenticate.\n',
    }
    const archiveBase = 'openspec/changes/archive/2026-01-01-auth'
    const specBefore = '# Auth Specification\n\n## Purpose\nAuth.\n\n## Requirements\n'
    const specAfter = `${specBefore}\n### Requirement: Auth\n\nThe system SHALL authenticate.\n`
    let specPath = ''
    let worktreeRoot = ''
    const git = new Stub((command, args) => {
      if (command !== 'git') return ok()
      if (args[0] === 'worktree' && args[1] === 'list') return worktreeListing(worktreeRoot)
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return ok('automation/impl/auth\n')
      if (args[0] === 'rev-parse') return ok(`${head}\n`)
      if (args[0] === 'remote' && args[1] === 'get-url') {
        return ok('https://github.com/owner/repo.git\n')
      }
      if (args[0] === 'rev-list') return ok(`${H2} ${H1}\n`)
      if (args[0] === 'ls-tree') {
        const revision = args[4]
        const prefix = args[6] ?? ''
        const normalized = prefix.endsWith('/') ? prefix : `${prefix}/`
        if (revision === H1) {
          return ok(
            Object.keys(changeFiles)
              .filter((path) => path.startsWith(normalized))
              .map((path) => `${path}\0`)
              .join(''),
          )
        }
        if (revision === H2 && prefix === 'openspec/changes/archive') {
          return ok(
            Object.keys(changeFiles)
              .map((path) => `${archiveBase}/${path.slice('openspec/changes/auth/'.length)}\0`)
              .join(''),
          )
        }
        return ok('')
      }
      if (args[0] === 'show') {
        const shown = args[1] ?? ''
        if (shown === `${H1}:openspec/specs/auth/spec.md`) return ok(specBefore)
        if (shown === `${H2}:openspec/specs/auth/spec.md`) return ok(specAfter)
        if (shown === `${H3}:openspec/specs/auth/spec.md`) return ok(specAfter)
        for (const [path, content] of Object.entries(changeFiles)) {
          const relative = path.slice('openspec/changes/auth/'.length)
          if (shown === `${H1}:${path}`) return ok(content)
          if (shown === `${H2}:${archiveBase}/${relative}`) return ok(content)
        }
        return ok('')
      }
      if (args[0] === 'diff') {
        if (args.includes('--name-status')) {
          return ok(
            [
              `R100\topenspec/changes/auth/proposal.md\t${archiveBase}/proposal.md`,
              `R100\topenspec/changes/auth/specs/auth/spec.md\t${archiveBase}/specs/auth/spec.md`,
              'M\topenspec/specs/auth/spec.md',
              '',
            ].join('\n'),
          )
        }
        const patch = patches.get(args[1] === '--cached' ? `${H2} ${H1}` : `${args[1]} ${args[2]}`)
        return patch === undefined
          ? { exitCode: 1, stdout: '', stderr: 'unexpected diff range' }
          : ok(patch)
      }
      if (args[0] === 'apply') {
        applied.push(readFileSync(args[args.length - 1] ?? '', 'utf8'))
        writeFileSync(specPath, specBefore, 'utf8')
        return ok()
      }
      if (args[0] === 'merge') {
        head = H3
        return ok()
      }
      if (args[0] === 'commit') {
        head = H4
        return ok()
      }
      if (args[0] === 'push') return ok()
      if (args[0] === 'ls-remote') {
        return ok(`${head}\trefs/heads/automation/impl/auth\n`)
      }
      return ok()
    })
    const headHolder = { value: H2 }
    const nowHolder = { value: NOW }
    const mergeableHolder = { value: 'CONFLICTING' }
    const reviews: unknown[] = [
      {
        id: 5,
        user: { login: 'owner' },
        state: 'APPROVED',
        commit_id: H2,
        submitted_at: '2026-01-01T00:20:00.000Z',
      },
    ]
    const current = await harness({
      headHolder,
      nowHolder,
      reviews,
      mergeableHolder,
    })
    const archiveWorkspace = workspaceOf(current.root)
    specPath = join(archiveWorkspace, 'openspec', 'specs', 'auth', 'spec.md')
    worktreeRoot = current.root
    await writePresentation(current.root, 5, {
      headSha: H2,
      presentedAt: '2026-01-01T00:15:00.000Z',
      commentId: 1,
    })
    await writeMonitorRecord(current.root, 5, {
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: H1,
        h2: H2,
        verified: true as const,
        archivedAt: '2026-01-01T00:30:00.000Z',
      },
    })
    const { acquireCheckoutLock } = await import('../src/host/state.ts')
    const lockGit = new Stub((command, args) =>
      command === 'git' && args[0] === 'rev-parse' ? ok('automation/impl/auth\n') : ok(),
    )
    await acquireCheckoutLock({
      root: current.root,
      job: 'monitor',
      runId: 'run-1',
      git: lockGit,
      ttlMs: 24 * 60 * 60 * 1000,
      waitMs: 0,
      now: () => NOW,
    })
    const tool = buildMonitorTool({
      resolveRoot: () => current.root,
      gh: current.gh,
      git,
      token: () => Promise.resolve('app-token'),
      api: current.api,
      receipts: () => current.receipts,
      reviews: () => current.reviews,
      mergeGate: () => ({
        authorize: () => Promise.resolve({ ok: true as const }),
        baseUpdate: async () => {
          const merged = await git.run('git', ['merge', '--no-ff', 'origin/main'])
          if (merged.exitCode !== 0) {
            return { ok: false as const, reason: 'the automatic merge conflicts with the base' }
          }
          const headNow = (await git.run('git', ['rev-parse', 'HEAD'])).stdout.trim()
          return { ok: true as const, head: headNow, transition: 'updated' as const }
        },
      }),
      readConfig: () => ({
        ...parseBacklogConfig(undefined, current.root),
        repository: 'owner/repo',
      }),
      now: () => nowHolder.value,
    })
    // The base merge resolves the conflict and pushes H3.
    const updated = (await tool.execute(
      { action: 'update', pullRequest: 5, runId: 'run-1' },
      EXEC,
    )) as { ok: boolean; head: string }
    expect(updated).toMatchObject({ ok: true, head: H3 })
    const archived = (await readMonitorRecord(current.root, 5))?.archive
    expect(archived?.h2).toBe(H2)
    expect(archived?.branchHead).toBeUndefined()

    // A base merge invalidates the H1 archive authorization; the monitor
    // restores the change instead of presenting or approving the new head.
    headHolder.value = H3
    mergeableHolder.value = 'MERGEABLE'
    nowHolder.value = Date.parse('2026-01-01T13:00:00.000Z')
    expect(current.receipts.issued).toHaveLength(0)
    const afterBaseMerge = (await tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(afterBaseMerge.decisions[0]?.action).toBe('unarchive')

    // A later remark cancels the merge and restores the change; the reverse
    // patch names only the archive commit's own `auth` spec change.
    reviews.push({
      id: 7,
      user: { login: 'owner' },
      state: 'CHANGES_REQUESTED',
      commit_id: H3,
      submitted_at: '2026-01-01T12:45:00.000Z',
      body: 'one more fix before the merge',
    })
    await mkdir(join(archiveWorkspace, 'openspec', 'changes', 'archive', '2026-01-01-auth'), {
      recursive: true,
    })
    await writeFile(
      join(archiveWorkspace, 'openspec', 'changes', 'archive', '2026-01-01-auth', 'proposal.md'),
      'Fixes #7\n',
      'utf8',
    )
    await mkdir(join(archiveWorkspace, 'openspec', 'specs', 'auth'), { recursive: true })
    await writeFile(
      join(archiveWorkspace, 'openspec', 'specs', 'auth', 'spec.md'),
      specAfter,
      'utf8',
    )
    const restored = (await tool.execute(
      { action: 'unarchive', pullRequest: 5, runId: 'run-1' },
      EXEC,
    )) as { ok: boolean; head?: string }
    expect(restored).toMatchObject({ ok: true, head: H4 })
    expect(applied).toHaveLength(1)
    expect(applied[0]).toContain('openspec/specs/auth/spec.md')
    expect(applied[0]).not.toContain('openspec/specs/other/spec.md')
    expect((await readMonitorRecord(current.root, 5))?.archive).toBeUndefined()
  })

  it('re-presents a green new implementation head before its first receipt exists', () => {
    const readyStatus = {
      readiness: { ready: true, state: 'ready' as const, detail: '', remedy: '' },
      state: 'ready' as const,
    }
    const decision = plan({
      pullRequest: {
        ...entry().pullRequest,
        headRefName: 'automation/impl/auth',
        headRefOid: NEXT,
      },
      presentation: { headSha: HEAD, presentedAt: PRESENTED_AT, commentId: 1 },
      receipt: 'missing',
      integrationStatus: readyStatus,
      approval: { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT },
    })
    expect(decision?.action).toBe('present')
  })

  it('defers remarks and publishes a completed conflict resolution regardless of mergeable', () => {
    const readyStatus = {
      readiness: { ready: true, state: 'ready' as const, detail: '', remedy: '' },
      state: 'ready' as const,
    }
    const implementation = {
      ...entry().pullRequest,
      headRefName: 'automation/impl/auth',
    }
    const remarkEntry = plan({
      pullRequest: { ...implementation, mergeable: 'CONFLICTING' },
      integrationStatus: readyStatus,
      comments: [
        {
          id: 77,
          login: 'owner',
          createdAt: '2026-01-01T02:00:00.000Z',
          body: 'please fix this before merging',
        },
      ],
    })
    expect(remarkEntry?.action).toBe('update')
    expect(remarkEntry?.remarksDeferred).toBe(true)
    expect(remarkEntry?.remarks?.length).toBe(1)
    const obligation = { baseHead: NEXT, branchHead: HEAD }
    for (const mergeable of ['UNKNOWN', 'MERGEABLE', 'CONFLICTING']) {
      const resolved = plan({
        pullRequest: { ...implementation, mergeable },
        integrationStatus: {
          ...readyStatus,
          state: 'review-required' as const,
          conflictAt: obligation,
        },
        integration: false,
        receipt: 'missing',
        localConflictResolution: 'resolved',
      })
      expect(resolved?.action).toBe('update')
    }
  })

  it('escalates once and posts no second comment', async () => {
    const { root, api, tool } = await harness({
      checks: [{ name: 'ci', status: 'completed', conclusion: 'failure' }],
    })
    await writePresentation(root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await writeMonitorRecord(root, 5, { failures: 2 })
    const first = (await tool.execute({ action: 'escalate', pullRequest: 5 }, EXEC)) as {
      escalated: boolean
    }
    const second = (await tool.execute({ action: 'escalate', pullRequest: 5 }, EXEC)) as {
      escalated: boolean
    }
    expect(first.escalated).toBe(true)
    expect(second.escalated).toBe(false)
    expect(api.calls.filter((call) => call.method === 'POST')).toHaveLength(1)
    const record = await readMonitorRecord(root, 5)
    expect(record?.checkNotificationAt).toBeDefined()
    expect(record?.escalatedAt).toBeUndefined()
    expect(record?.conflictEscalation).toBeUndefined()
  })

  it('scans every open automation pull request and reports the decision', async () => {
    const { root, tool } = await harness()
    await writePresentation(root, 5, { headSha: HEAD, presentedAt: PRESENTED_AT, commentId: 1 })
    const scanned = (await tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ number: number; action: string }>
    }
    expect(scanned.decisions.map((decision) => decision.number)).toEqual([5])
    expect(scanned.decisions[0]?.action).toBe('approve')
  })

  it('returns to ordinary present and review decisions once the local conflict resolution is published', () => {
    const readyStatus = {
      readiness: { ready: true, state: 'ready' as const, detail: '', remedy: '' },
      state: 'ready' as const,
    }
    const obligation = { baseHead: NEXT, branchHead: HEAD }
    const implementation = {
      ...entry().pullRequest,
      headRefName: 'automation/impl/auth',
    }
    const unresolvedStatus = {
      ...readyStatus,
      state: 'review-required' as const,
      conflictAt: obligation,
    }
    for (const mergeable of ['UNKNOWN', 'MERGEABLE', 'CONFLICTING'] as const) {
      const beforePush = plan({
        pullRequest: { ...implementation, mergeable, headRefOid: HEAD },
        integrationStatus: unresolvedStatus,
        integration: false,
        receipt: 'missing',
        localConflictResolution: 'resolved',
        localBranchHead: NEXT,
      })
      expect(beforePush?.action, mergeable).toBe('update')
      const afterPush = plan({
        pullRequest: { ...implementation, mergeable, headRefOid: NEXT },
        integrationStatus: unresolvedStatus,
        integration: false,
        receipt: 'missing',
        localConflictResolution: 'resolved',
        localBranchHead: NEXT,
      })
      expect(afterPush?.action, mergeable).toBe('present')
      const approved = plan({
        pullRequest: { ...implementation, mergeable, headRefOid: NEXT },
        presentation: { headSha: NEXT, presentedAt: PRESENTED_AT, commentId: 1 },
        reviews: [
          {
            id: 6,
            login: 'owner',
            state: 'APPROVED',
            commitId: NEXT,
            submittedAt: APPROVED_AT,
          },
        ],
        approval: { reviewId: 6, commitSha: NEXT, approvedAt: APPROVED_AT },
        monitor: { processedReviews: [6] },
        receipt: 'match',
        integrationStatus: unresolvedStatus,
        integration: false,
        localConflictResolution: 'resolved',
        localBranchHead: NEXT,
      })
      expect(approved?.action, mergeable).toBe('review')
    }
  })

  it('records both REST numeric and GraphQL node ids when the owner approves through the monitor', async () => {
    const current = await harness({
      receiptVerified: false,
      reviews: [
        {
          id: 80,
          node_id: 'PRR_example',
          user: { login: 'owner' },
          state: 'APPROVED',
          commit_id: HEAD,
          submitted_at: APPROVED_AT,
        },
      ],
    })
    await writePresentation(current.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    expect(await current.tool.execute({ action: 'approve', pullRequest: 5 }, EXEC)).toMatchObject({
      ok: true,
    })
    expect(await readApproval(current.root, 5)).toMatchObject({
      reviewId: 80,
      nodeId: 'PRR_example',
    })
  })

  it('moves a re-planned change from the A/B refusal through the B approval to the archive', async () => {
    const { root, receipts, tool } = await harness({ receiptVerified: false })
    const implementation = {
      pullRequest: { ...entry().pullRequest, headRefName: 'automation/impl/auth' },
      monitor: { failures: 0 },
      approval: { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT },
      integration: true,
      integrationStatus: {
        readiness: { ready: true, state: 'ready', detail: '', remedy: '' },
        state: 'ready' as const,
      },
    }
    // Plan B is approved but the receipt still signs plan A: the archive waits.
    expect(plan({ ...implementation, receipt: 'mismatch' })?.action).toBe('approve')
    await writePresentation(root, 5, { headSha: HEAD, presentedAt: PRESENTED_AT, commentId: 1 })
    const signed = (await tool.execute({ action: 'approve', pullRequest: 5 }, EXEC)) as {
      ok: boolean
    }
    expect(signed.ok).toBe(true)
    expect(receipts.issued).toHaveLength(1)
    // With the B receipt current and the integration PASS present, the archive resumes.
    expect(
      plan({
        ...implementation,
        monitor: { processedReviews: [5], failures: 0 },
        receipt: 'match',
      })?.action,
    ).toBe('archive')
  })

  it('records the review commit, never a later head, and refuses the H1 approval for H2', async () => {
    const reviews: unknown[] = [
      {
        id: 5,
        user: { login: 'owner' },
        state: 'APPROVED',
        commit_id: HEAD,
        submitted_at: APPROVED_AT,
      },
    ]
    const { root, gh, tool } = await harness({
      headRefName: 'automation/change/auth',
      headRefOid: NEXT,
      reviews,
    })
    // H1 was presented and approved; the head is already H2.
    await writePresentation(root, 5, { headSha: HEAD, presentedAt: PRESENTED_AT, commentId: 1 })
    const early = (await tool.execute({ action: 'approve', pullRequest: 5 }, EXEC)) as {
      ok: boolean
      reason?: string
    }
    expect(early.ok).toBe(false)
    expect(early.reason).toContain('present')
    expect(await readApproval(root, 5)).toBeUndefined()
    const merged = (await tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)) as {
      ok: boolean
    }
    expect(merged.ok).toBe(false)
    expect(gh.calls.some((call) => call.args[1] === 'merge')).toBe(false)

    // H2 is presented and then approved by its own review: the merge proceeds.
    const presented = (await tool.execute({ action: 'present', pullRequest: 5 }, EXEC)) as {
      presented: { headSha: string; presentedAt: string }
    }
    expect(presented.presented.headSha).toBe(NEXT)
    reviews.splice(0, reviews.length, {
      id: 6,
      user: { login: 'owner' },
      state: 'APPROVED',
      commit_id: NEXT,
      submitted_at: new Date(Date.parse(presented.presented.presentedAt) + 60_000).toISOString(),
    })
    const approved = (await tool.execute({ action: 'approve', pullRequest: 5 }, EXEC)) as {
      ok: boolean
    }
    expect(approved.ok).toBe(true)
    expect(await readApproval(root, 5)).toMatchObject({ reviewId: 6, commitSha: NEXT })
    const after = (await tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)) as {
      ok: boolean
    }
    expect(after.ok).toBe(true)
    expect(gh.calls.some((call) => call.args[1] === 'merge')).toBe(true)
  })

  it('refuses a merge under a later owner remark or a dismissed approval', async () => {
    const archive = {
      change: 'auth',
      pullRequest: 5,
      h1: BEFORE,
      h2: HEAD,
      verified: true as const,
      archivedAt: '2026-01-01T00:30:00.000Z',
    }
    const comments: unknown[] = []
    const remark = await harness({
      comments,
      reviews: [
        {
          id: 5,
          user: { login: 'owner' },
          state: 'APPROVED',
          commit_id: BEFORE,
          submitted_at: APPROVED_AT,
        },
      ],
    })
    addArchiveProof(remark.git, BEFORE, HEAD)
    await writePresentation(remark.root, 5, {
      headSha: BEFORE,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await writeApproval(remark.root, 5, {
      reviewId: 5,
      commitSha: BEFORE,
      approvedAt: APPROVED_AT,
    })
    await writeMonitorRecord(remark.root, 5, { processedReviews: [5], archive })
    // No remark yet: the merge is allowed and passes the expected head.
    const scan = (await remark.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(scan.decisions[0]?.action).toBe('merge')
    expect(await remark.tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)).toMatchObject({
      ok: true,
    })
    // The owner's later comment arrives after the archive commit: the planner
    // now says unarchive, and the merge never reaches `gh pr merge` again.
    comments.push({ id: 9, user: { login: 'owner' }, created_at: '2026-01-01T02:00:00.000Z' })
    const late = (await remark.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(late.decisions[0]?.action).toBe('unarchive')
    const refused = (await remark.tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)) as {
      ok: boolean
    }
    expect(refused.ok).toBe(false)
    expect(remark.gh.calls.filter((call) => call.args[1] === 'merge')).toHaveLength(1)

    // A dismissed review leaves only the stored approval record, which the merge
    // must not treat as the current permission.
    const dismissed = await harness({
      reviews: [
        {
          id: 5,
          user: { login: 'owner' },
          state: 'DISMISSED',
          commit_id: BEFORE,
          submitted_at: APPROVED_AT,
        },
      ],
    })
    await writePresentation(dismissed.root, 5, {
      headSha: BEFORE,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await writeApproval(dismissed.root, 5, {
      reviewId: 5,
      commitSha: BEFORE,
      approvedAt: APPROVED_AT,
    })
    await writeMonitorRecord(dismissed.root, 5, {
      processedReviews: [5],
      archive,
    })
    addArchiveProof(dismissed.git, BEFORE, HEAD)
    const dismissedScan = (await dismissed.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(dismissedScan.decisions[0]?.action).not.toBe('merge')
    expect(await dismissed.tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)).toMatchObject({
      ok: false,
    })
    expect(dismissed.gh.calls.some((call) => call.args[1] === 'merge')).toBe(false)
  })

  it('signs and merges nothing before the check set arrives, then does once it is green', async () => {
    const checks: unknown[] = []
    const { root, gh, receipts, tool } = await harness({
      headRefName: 'automation/change/auth',
      checks,
      receiptVerified: false,
    })
    await writePresentation(root, 5, { headSha: HEAD, presentedAt: PRESENTED_AT, commentId: 1 })
    const empty = (await tool.execute({ action: 'approve', pullRequest: 5 }, EXEC)) as {
      ok: boolean
    }
    expect(empty.ok).toBe(false)
    expect(receipts.issued).toHaveLength(0)
    expect(await readApproval(root, 5)).toBeUndefined()
    expect(await tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)).toMatchObject({
      ok: false,
    })
    // A check run arrives green: the same approval now signs and merges.
    checks.push(...greenChecks())
    const signed = (await tool.execute({ action: 'approve', pullRequest: 5 }, EXEC)) as {
      ok: boolean
    }
    expect(signed.ok).toBe(true)
    expect(receipts.issued).toHaveLength(1)
    expect(await tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)).toMatchObject({
      ok: true,
    })
    expect(gh.calls.some((call) => call.args[1] === 'merge')).toBe(true)
  })

  it('never automates a pull request by another author or from another repository', async () => {
    const foreignAuthor = await harness({ author: 'dev' })
    await writePresentation(foreignAuthor.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await writeApproval(foreignAuthor.root, 5, {
      reviewId: 5,
      commitSha: HEAD,
      approvedAt: APPROVED_AT,
    })
    const scanned = (await foreignAuthor.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(scanned.decisions[0]?.action).toBe('ignore')
    const posts = foreignAuthor.api.calls.filter((call) => call.method === 'POST')
    expect(posts).toHaveLength(0)
    expect(
      await foreignAuthor.tool.execute({ action: 'present', pullRequest: 5 }, EXEC),
    ).toMatchObject({ ok: false })
    expect(
      await foreignAuthor.tool.execute({ action: 'approve', pullRequest: 5 }, EXEC),
    ).toMatchObject({ ok: false })
    expect(
      await foreignAuthor.tool.execute({ action: 'merge', pullRequest: 5 }, EXEC),
    ).toMatchObject({ ok: false })
    expect(foreignAuthor.gh.calls.some((call) => call.args[1] === 'merge')).toBe(false)
    expect(foreignAuthor.api.calls.filter((call) => call.method === 'POST')).toHaveLength(0)

    const fork = await harness({ headRepositoryOwner: 'someone-else' })
    const forkScan = (await fork.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(forkScan.decisions[0]?.action).toBe('ignore')
  })

  it('does not merge a proposal whose receipt was replaced after the approval', async () => {
    const { root, gh, tool } = await harness({ receiptVerified: false })
    await writePresentation(root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await writeApproval(root, 5, {
      reviewId: 5,
      commitSha: HEAD,
      approvedAt: APPROVED_AT,
    })
    await writeMonitorRecord(root, 5, { processedReviews: [5] })
    // The Host's verify now refuses: the stored signature is not the current plan.
    const scanned = (await tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(scanned.decisions[0]?.action).toBe('wait')
    expect(await tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)).toMatchObject({
      ok: false,
    })
    expect(gh.calls.some((call) => call.args[1] === 'merge')).toBe(false)
  })

  it('unarchives a late remark over a later approval and requires a new cycle', async () => {
    const reviews: unknown[] = [
      {
        id: 5,
        user: { login: 'owner' },
        state: 'APPROVED',
        commit_id: HEAD,
        submitted_at: APPROVED_AT,
      },
      {
        id: 6,
        user: { login: 'owner' },
        state: 'CHANGES_REQUESTED',
        commit_id: HEAD,
        submitted_at: '2026-01-01T02:30:00.000Z',
      },
      {
        id: 7,
        user: { login: 'owner' },
        state: 'APPROVED',
        commit_id: HEAD,
        submitted_at: '2026-01-01T03:00:00.000Z',
      },
    ]
    const restoredHead = 'c'.repeat(40)
    const headHolder = { value: NEXT }
    const {
      root,
      gh,
      api,
      receipts,
      reviews: reviewStatus,
      tool,
    } = await harness({
      reviews,
      headHolder,
    })
    await writePresentation(root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await writeApproval(root, 5, {
      reviewId: 7,
      commitSha: HEAD,
      approvedAt: '2026-01-01T03:00:00.000Z',
    })
    await writeMonitorRecord(root, 5, {
      processedReviews: [5, 7],
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: HEAD,
        h2: NEXT,
        verified: true as const,
        archivedAt: '2026-01-01T02:00:00.000Z',
      },
    })
    // The later approval does not hide the remark that followed the archive.
    const scanned = (await tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(scanned.decisions[0]?.action).toBe('unarchive')
    expect(await tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)).toMatchObject({
      ok: false,
    })
    expect(gh.calls.some((call) => call.args[1] === 'merge')).toBe(false)

    // The restore step restores the change and pushes a new head; the next poll
    // sees an unapproved head and presents it instead of merging the old one.
    const restoreWorkspace = workspaceOf(root)
    await mkdir(join(restoreWorkspace, 'openspec', 'changes', 'archive', '2026-01-01-auth'), {
      recursive: true,
    })
    await writeFile(
      join(restoreWorkspace, 'openspec', 'changes', 'archive', '2026-01-01-auth', 'proposal.md'),
      'Fixes #7\n',
      'utf8',
    )
    await mkdir(join(restoreWorkspace, 'openspec', 'specs', 'auth'), { recursive: true })
    await writeFile(
      join(restoreWorkspace, 'openspec', 'specs', 'auth', 'spec.md'),
      ARCHIVE_SPEC_AFTER,
      'utf8',
    )
    const { acquireCheckoutLock } = await import('../src/host/state.ts')
    const lockGit = new Stub((command, args) =>
      command === 'git' && args[0] === 'rev-parse' ? ok('automation/impl/auth\n') : ok(),
    )
    await acquireCheckoutLock({
      root,
      job: 'monitor',
      runId: 'run-1',
      git: lockGit,
      ttlMs: 600_000,
      waitMs: 0,
      now: () => NOW,
    })
    let restoreHead = NEXT
    const restoreGit = new Stub((command, args) => {
      if (command !== 'git') return ok()
      if (args[0] === 'worktree' && args[1] === 'list') return worktreeListing(root)
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok('automation/impl/auth\n')
      }
      if (args[0] === 'rev-parse') return ok(`${restoreHead}\n`)
      if (args[0] === 'remote' && args[1] === 'get-url') {
        return ok('https://github.com/owner/repo.git\n')
      }
      if (args[0] === 'commit') {
        restoreHead = restoredHead
        return ok()
      }
      if (args[0] === 'push' || args[0] === 'mv') return ok()
      if (args[0] === 'diff' && args.includes('openspec/specs')) return ok('reverse archive sync\n')
      if (args[0] === 'apply') {
        writeFileSync(
          join(restoreWorkspace, 'openspec', 'specs', 'auth', 'spec.md'),
          ARCHIVE_SPEC_BEFORE,
          'utf8',
        )
        return ok()
      }
      if (args[0] === 'ls-remote') {
        return ok(`${restoreHead}\trefs/heads/automation/impl/auth\n`)
      }
      return archiveSuccessorGitResult(args) ?? ok()
    })
    const restoreTool = buildMonitorTool({
      resolveRoot: () => root,
      gh,
      git: restoreGit,
      token: () => Promise.resolve('app-token'),
      api,
      receipts: () => receipts,
      reviews: () => reviewStatus,
      readConfig: () => ({ ...parseBacklogConfig(undefined, root), repository: 'owner/repo' }),
      now: () => NOW,
    })
    expect(
      await restoreTool.execute({ action: 'unarchive', pullRequest: 5, runId: 'run-1' }, EXEC),
    ).toMatchObject({ ok: true, head: restoredHead })
    expect(restoreGit.calls.some((call) => call.args[0] === 'mv')).toBe(true)
    headHolder.value = restoredHead
    const after = (await restoreTool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(after.decisions[0]?.action).toBe('present')
    expect(await readMonitorRecord(root, 5).then((record) => record?.archive)).toBeUndefined()
  })
})

describe('dependency approval', () => {
  const dependencyEntry = (overrides: Partial<MonitorEntry> = {}): MonitorEntry =>
    entry({
      pullRequest: {
        ...entry().pullRequest,
        headRefName: 'automation/dependencies/2026-12-14',
      },
      receipt: 'missing',
      integration: false,
      dependencyAssessment: { ok: true },
      ...overrides,
    })
  const decide = (entryValue: MonitorEntry) =>
    planMonitor({
      entries: [entryValue],
      identity: IDENTITY,
      repository: REPOSITORY,
      now: NOW,
    })[0]

  it('plans merge for the owner approval on the presented dependency head without receipt or spec PASS', () => {
    expect(pullRequestKind('automation/dependencies/2026-12-14')).toMatchObject({
      kind: 'dependency',
    })
    expect(decide(dependencyEntry())).toMatchObject({ kind: 'dependency', action: 'merge' })
  })

  it('invalidates approval on a new head, ignores foreign and app reviews, and waits on red checks', () => {
    const moved = dependencyEntry({
      pullRequest: { ...dependencyEntry().pullRequest, headRefOid: NEXT },
    })
    expect(decide(moved)?.action).toBe('present')
    const foreign = dependencyEntry({
      reviews: [
        {
          id: 6,
          login: 'stranger',
          state: 'APPROVED',
          commitId: HEAD,
          submittedAt: APPROVED_AT,
        },
      ],
    })
    expect(decide(foreign)?.action).toBe('wait')
    const app = dependencyEntry({
      reviews: [
        {
          id: 7,
          login: 'dsh-agent[bot]',
          state: 'APPROVED',
          commitId: HEAD,
          submittedAt: APPROVED_AT,
        },
      ],
    })
    expect(decide(app)?.action).toBe('wait')
    const red = dependencyEntry({
      checks: [{ name: 'ci', status: 'completed', conclusion: 'failure' }],
    })
    expect(decide(red)?.action).toBe('wait')
  })

  it('merges the dependency pull request with the app token after live re-read', async () => {
    const current = await harness({ headRefName: 'automation/dependencies/2026-12-14' })
    await mkdir(join(current.root, '.dsh', 'backlog', 'dependency'), { recursive: true })
    await writeFile(
      join(current.root, '.dsh', 'backlog', 'dependency', 'report.json'),
      JSON.stringify({
        runId: 'run-1',
        fetchedAt: PRESENTED_AT,
        date: '2026-12-14',
        sha: HEAD,
        checkedAt: PRESENTED_AT,
        rows: [
          {
            id: 'mcp-client',
            state: 'update',
            current: '2.2.0',
            target: '2.3.0',
            latest: '2.3.0',
            detail: 'Update.',
            releaseAvailable: true,
          },
        ],
        selected: ['mcp-client'],
        skipped: [],
        assessments: [
          {
            row: 'mcp-client',
            sha: HEAD,
            current: '2.2.0',
            target: '2.3.0',
            sources: ['https://example.test/releases'],
            comparison: 'no-overlap',
            findings: [],
          },
        ],
        deferred: [],
        procedures: [
          {
            row: 'mcp-client',
            target: '2.3.0',
            documents: ['packages/plugin-mcp-lazy/package.json'],
            commands: [],
          },
        ],
        gates: [],
        pullRequest: 5,
        head: HEAD,
      }),
    )
    await writePresentation(current.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    const merged = (await current.tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)) as {
      ok: boolean
      merged?: number
    }
    expect(merged).toMatchObject({ ok: true, merged: 5 })
    const mergeCall = current.gh.calls.find(
      (call) => call.args[0] === 'pr' && call.args[1] === 'merge',
    )
    expect(mergeCall?.args).toEqual(['pr', 'merge', '5', '--merge', '--match-head-commit', HEAD])
    expect(current.receipts.issued).toHaveLength(0)
  })

  it('answers a standalone dependency question in place without moving the head or losing approval', async () => {
    const ownerBody = 'Why is this update inside the declared range?'
    const dependency = entry({
      pullRequest: {
        ...entry().pullRequest,
        headRefName: 'automation/dependencies/2026-12-14',
      },
      comments: [
        {
          id: 501,
          login: 'owner',
          createdAt: '2026-01-01T02:00:00.000Z',
          body: ownerBody,
        },
      ],
      reviews: [],
      receipt: 'missing',
      integration: false,
      dependencyAssessment: { ok: true },
    })
    const remark = outstandingRemarks(dependency, IDENTITY)[0]
    if (remark === undefined) throw new Error('missing owner question')
    const current = await harness({
      headRefName: 'automation/dependencies/2026-12-14',
      body: '## Updated\n\n- No issue reference.\n',
      comments: [
        {
          id: 501,
          user: { login: 'owner' },
          created_at: '2026-01-01T02:00:00.000Z',
          body: ownerBody,
        },
        {
          id: 502,
          user: { login: IDENTITY.appLogin, id: IDENTITY.appAccountId, type: 'Bot' },
          created_at: '2026-01-01T02:05:00.000Z',
          body: `It stays inside the declared range.\n\n${replyMarker(remark)}`,
        },
      ],
    })
    await mkdir(join(current.root, '.dsh', 'backlog', 'dependency'), { recursive: true })
    const reportPath = join(current.root, '.dsh', 'backlog', 'dependency', 'report.json')
    await writeFile(
      reportPath,
      JSON.stringify({
        runId: 'run-1',
        fetchedAt: PRESENTED_AT,
        date: '2026-12-14',
        sha: HEAD,
        checkedAt: PRESENTED_AT,
        rows: [
          {
            id: 'mcp-client',
            state: 'update',
            current: '2.2.0',
            target: '2.3.0',
            latest: '2.3.0',
            detail: 'Update.',
            releaseAvailable: true,
          },
        ],
        selected: ['mcp-client'],
        skipped: [],
        assessments: [
          {
            row: 'mcp-client',
            sha: HEAD,
            current: '2.2.0',
            target: '2.3.0',
            sources: ['https://example.test/releases'],
            comparison: 'no-overlap',
            findings: [],
          },
        ],
        deferred: [],
        procedures: [
          {
            row: 'mcp-client',
            target: '2.3.0',
            documents: ['packages/plugin-mcp-lazy/package.json'],
            commands: [],
          },
        ],
        gates: [],
        pullRequest: 5,
        head: HEAD,
      }),
    )
    await writePresentation(current.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await writeApproval(current.root, 5, {
      reviewId: 5,
      commitSha: HEAD,
      approvedAt: APPROVED_AT,
    })
    const reportBefore = await readFile(reportPath, 'utf8')
    const scanned = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string; kind?: string; remarks?: Array<{ id: string }> }>
      remarkDeliveries: Array<Record<string, unknown>>
    }
    expect(scanned.decisions[0]).toMatchObject({ kind: 'dependency', action: 'update' })
    expect(scanned.decisions[0]?.remarks?.map((item) => item.id)).toEqual(['comment:501'])
    expect(scanned.remarkDeliveries).toEqual([])
    const confirmed = (await current.tool.execute(
      { action: 'confirm-reply', pullRequest: 5 },
      EXEC,
    )) as { ok: boolean; confirmed: string[]; pending: unknown[] }
    expect(confirmed).toMatchObject({ ok: true, confirmed: ['comment:501'], pending: [] })
    expect((await readMonitorRecord(current.root, 5))?.processedRemarks?.['comment:501']).toBe(
      remark.revision,
    )
    expect(await readApproval(current.root, 5)).toMatchObject({ commitSha: HEAD })
    expect(await readFile(reportPath, 'utf8')).toBe(reportBefore)
    expect(current.git.calls.some((call) => call.args[0] === 'push')).toBe(false)
    const after = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string; kind?: string }>
    }
    expect(after.decisions[0]).toMatchObject({ kind: 'dependency', action: 'merge' })
    const merged = (await current.tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)) as {
      ok: boolean
      merged?: number
    }
    expect(merged).toMatchObject({ ok: true, merged: 5 })
  })

  it('blocks the dependency merge without current saved assessments for this pull request and head', async () => {
    const valid = {
      runId: 'run-1',
      fetchedAt: PRESENTED_AT,
      date: '2026-12-14',
      sha: HEAD,
      checkedAt: PRESENTED_AT,
      rows: [
        {
          id: 'mcp-client',
          state: 'update',
          current: '2.2.0',
          target: '2.3.0',
          latest: '2.3.0',
          detail: 'Update.',
          releaseAvailable: true,
        },
      ],
      selected: ['mcp-client'],
      skipped: [],
      assessments: [
        {
          row: 'mcp-client',
          sha: HEAD,
          current: '2.2.0',
          target: '2.3.0',
          sources: ['https://example.test/releases'],
          comparison: 'no-overlap',
          findings: [],
        },
      ],
      deferred: [],
      procedures: [
        {
          row: 'mcp-client',
          target: '2.3.0',
          documents: ['packages/plugin-mcp-lazy/package.json'],
          commands: [],
        },
      ],
      gates: [],
      pullRequest: 5,
      head: HEAD,
    }
    const cases: Array<Record<string, unknown> | undefined> = [
      undefined,
      { ...valid, assessments: [] },
      { ...valid, assessments: [{ ...valid.assessments[0], sha: NEXT }] },
      { ...valid, head: NEXT },
      { ...valid, pullRequest: 9 },
      { ...valid, procedures: [] },
    ]
    for (const report of cases) {
      const current = await harness({ headRefName: 'automation/dependencies/2026-12-14' })
      if (report !== undefined) {
        await mkdir(join(current.root, '.dsh', 'backlog', 'dependency'), { recursive: true })
        await writeFile(
          join(current.root, '.dsh', 'backlog', 'dependency', 'report.json'),
          JSON.stringify(report),
        )
      }
      await writePresentation(current.root, 5, {
        headSha: HEAD,
        presentedAt: PRESENTED_AT,
        commentId: 1,
      })
      const merged = (await current.tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)) as {
        ok: boolean
      }
      expect(merged.ok).toBe(false)
      expect(
        current.gh.calls.some((call) => call.args[0] === 'pr' && call.args[1] === 'merge'),
      ).toBe(false)
      const scanned = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
        decisions: Array<{ action: string; reasons?: string[] }>
      }
      expect(scanned.decisions[0]?.action).toBe('wait')
      expect(scanned.decisions[0]?.reasons?.join(' ')).toMatch(/assessment|report|blocked/u)
    }
  })
})

describe('monitor P0 regressions', () => {
  it('refuses automation ownership on id, repository, or target-branch mismatch', () => {
    expect(plan({ pullRequest: { ...entry().pullRequest, baseRefName: 'release' } })?.action).toBe(
      'ignore',
    )
    expect(
      plan({
        pullRequest: {
          ...entry().pullRequest,
          authorAccount: { login: IDENTITY.appLogin, id: 900, type: 'Bot' },
        },
      })?.action,
    ).toBe('ignore')
    expect(
      plan({ pullRequest: { ...entry().pullRequest, headRepository: 'someone/repo' } })?.action,
    ).toBe('ignore')
    expect(
      plan({ pullRequest: { ...entry().pullRequest, baseRepository: 'someone/repo' } })?.action,
    ).toBe('ignore')
  })

  it('never lets approval or archive hide an unconfirmed owner remark', () => {
    const hidden = plan({
      pullRequest: { ...entry().pullRequest, headRefName: 'automation/change/auth' },
      comments: [{ id: 41, login: 'owner', createdAt: '2026-01-01T10:02:00.000Z', body: 'fix' }],
      reviews: [
        {
          id: 5,
          login: 'owner',
          state: 'APPROVED',
          commitId: HEAD,
          submittedAt: '2026-01-01T10:03:00.000Z',
        },
      ],
      monitor: { processedReviews: [5], remarksProcessedAt: '2026-01-01T10:03:00.000Z' },
    })
    expect(['approve', 'merge']).not.toContain(hidden?.action)
    const reviewBody = plan({
      pullRequest: { ...entry().pullRequest, headRefName: 'automation/change/auth' },
      reviews: [
        {
          id: 5,
          login: 'owner',
          state: 'APPROVED',
          commitId: HEAD,
          submittedAt: APPROVED_AT,
          body: 'please rename the field',
        },
      ],
      monitor: { processedReviews: [5] },
      approval: { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT },
    })
    expect(['approve', 'merge']).not.toContain(reviewBody?.action)
  })

  it('keeps the archive merge cancelled after confirm-reply until restoration and fresh approval', async () => {
    const ownerBody = 'Please revise the implementation before merging.'
    const ownerRemark = outstandingRemarks(
      entry({
        comments: [
          {
            id: 901,
            login: 'owner',
            createdAt: '2026-01-01T02:00:00.000Z',
            body: ownerBody,
          },
        ],
      }),
      IDENTITY,
    ).find((remark) => remark.id === 'comment:901')
    if (ownerRemark === undefined) throw new Error('missing owner remark')
    const current = await harness({
      headRefOid: NEXT,
      headRefName: 'automation/impl/auth',
      comments: [
        {
          id: 901,
          user: { login: 'owner' },
          created_at: '2026-01-01T02:00:00.000Z',
          body: ownerBody,
        },
        {
          id: 902,
          user: { login: IDENTITY.appLogin, id: IDENTITY.appAccountId, type: 'Bot' },
          created_at: '2026-01-01T02:05:00.000Z',
          body: `Revised in the next revision.\n\n${replyMarker(ownerRemark)}`,
        },
      ],
    })
    await writePresentation(current.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await writeApproval(current.root, 5, {
      reviewId: 5,
      commitSha: HEAD,
      approvedAt: APPROVED_AT,
    })
    await writeMonitorRecord(current.root, 5, {
      processedReviews: [5],
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: HEAD,
        h2: NEXT,
        verified: true as const,
        archivedAt: '2026-01-01T01:30:00.000Z',
      },
    })
    await writeIssueBinding(current.root, {
      version: 1,
      repository: 'owner/repo',
      issue: 7,
      checkout: current.root,
      taskId: 'task-7',
      sessionId: 'session-7',
      status: 'active',
      change: 'auth',
      participation: 'label-driven',
      stageHistory: [],
      deliveries: [],
      pendingWrites: [],
      replies: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })
    let archiveAtDelivery: Record<string, unknown> | undefined
    const tool = buildMonitorTool({
      resolveRoot: () => current.root,
      gh: current.gh,
      git: current.git,
      token: () => Promise.resolve('app-token'),
      api: current.api,
      receipts: () => current.receipts,
      reviews: () => current.reviews,
      readConfig: () => ({
        ...parseBacklogConfig(undefined, current.root),
        repository: 'owner/repo',
      }),
      now: () => NOW,
      sessions: () => ({
        prompt: async () => {
          archiveAtDelivery = (await readMonitorRecord(current.root, 5))?.archive as
            | Record<string, unknown>
            | undefined
          return { accepted: true }
        },
      }),
    })
    const scanned = (await tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(scanned.decisions[0]?.action).toBe('unarchive')
    expect(archiveAtDelivery?.interruptedAt).toBeTypeOf('string')
    expect((await readMonitorRecord(current.root, 5))?.archive?.interruptedAt).toBeTypeOf('string')
    expect(await tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)).toMatchObject({
      ok: false,
    })
    const confirmed = (await tool.execute({ action: 'confirm-reply', pullRequest: 5 }, EXEC)) as {
      ok: boolean
      confirmed: string[]
    }
    expect(confirmed).toMatchObject({ ok: true, confirmed: ['comment:901'] })
    const afterReply = await readMonitorRecord(current.root, 5)
    expect(afterReply?.processedRemarks?.['comment:901']).toBe(ownerRemark.revision)
    expect(afterReply?.archive?.interruptedAt).toBeTypeOf('string')
    expect(await tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)).toMatchObject({
      ok: false,
    })
    expect(current.gh.calls.some((call) => call.args[0] === 'pr' && call.args[1] === 'merge')).toBe(
      false,
    )
  })

  it('identifies every inline review comment by its own id and confirms only its own thread', () => {
    const remarks = outstandingRemarks(
      entry({
        comments: [
          {
            id: 41,
            login: 'owner',
            createdAt: '2026-01-01T02:00:00.000Z',
            kind: 'review',
            threadId: 41,
            body: 'root',
          },
          {
            id: 42,
            login: 'owner',
            createdAt: '2026-01-01T02:01:00.000Z',
            kind: 'review',
            threadId: 41,
            inReplyTo: 41,
            body: 'reply',
          },
        ],
      }),
      IDENTITY,
    )
    expect(remarks.map((item) => item.id)).toEqual(['review-comment:41', 'review-comment:42'])
    const root = remarks[0]
    if (root === undefined) throw new Error('missing remark')
    const otherThread = entry({
      comments: [
        {
          id: 90,
          login: IDENTITY.appLogin,
          createdAt: '2026-01-01T03:00:00.000Z',
          kind: 'review',
          threadId: 90,
          body: `Addressed.\n\n${replyMarker(root)}`,
        },
        {
          id: 91,
          login: IDENTITY.appLogin,
          createdAt: '2026-01-01T03:01:00.000Z',
          kind: 'review',
          threadId: 41,
          inReplyTo: 41,
          body: `Addressed here.\n\n${replyMarker(root)}`,
        },
      ],
    })
    expect(remarkReplyConfirmed(otherThread, root, IDENTITY.appLogin)).toBe(true)
    const onlyOther = entry({
      comments: [
        {
          id: 90,
          login: IDENTITY.appLogin,
          createdAt: '2026-01-01T03:00:00.000Z',
          kind: 'review',
          threadId: 90,
          body: `Addressed.\n\n${replyMarker(root)}`,
        },
      ],
    })
    expect(remarkReplyConfirmed(onlyOther, root, IDENTITY.appLogin)).toBe(false)
  })

  it('does not fall back to an older approval or accept equal-time or superseded approvals', () => {
    const dismissed = plan({
      pullRequest: { ...entry().pullRequest, headRefName: 'automation/change/auth' },
      reviews: [
        {
          id: 10,
          login: 'owner',
          state: 'APPROVED',
          commitId: HEAD,
          submittedAt: '2026-01-01T00:30:00.000Z',
        },
        {
          id: 20,
          login: 'owner',
          state: 'DISMISSED',
          commitId: HEAD,
          submittedAt: APPROVED_AT,
        },
      ],
      approval: { reviewId: 20, commitSha: HEAD, approvedAt: APPROVED_AT },
      monitor: { processedReviews: [20] },
    })
    expect(['approve', 'merge']).not.toContain(dismissed?.action)
    const equalTime = plan({
      pullRequest: { ...entry().pullRequest, headRefName: 'automation/change/auth' },
      reviews: [
        {
          id: 5,
          login: 'owner',
          state: 'APPROVED',
          commitId: HEAD,
          submittedAt: PRESENTED_AT,
        },
      ],
    })
    expect(equalTime?.action).toBe('wait')
    const superseded = plan({
      pullRequest: { ...entry().pullRequest, headRefName: 'automation/impl/auth' },
      reviews: [
        {
          id: 5,
          login: 'owner',
          state: 'APPROVED',
          commitId: HEAD,
          submittedAt: APPROVED_AT,
        },
        {
          id: 6,
          login: 'owner',
          state: 'CHANGES_REQUESTED',
          commitId: HEAD,
          submittedAt: '2026-01-01T02:00:00.000Z',
        },
      ],
      approval: { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT },
      monitor: {
        processedReviews: [5],
        remarksProcessedAt: '2026-01-01T02:30:00.000Z',
        archive: {
          change: 'auth',
          pullRequest: 5,
          h1: BEFORE,
          h2: HEAD,
          verified: true as const,
          archivedAt: '2026-01-01T00:30:00.000Z',
        },
      },
      integration: true,
    })
    expect(['merge', 'approve']).not.toContain(superseded?.action)
  })

  it('refuses a competing monitor run while the monitor lease is live', async () => {
    const current = await harness()
    const { acquireLease } = await import('../src/host/state.ts')
    const got = await acquireLease({
      root: current.root,
      job: 'monitor',
      runId: 'run-1',
      ttlMs: 600_000,
      now: () => NOW,
    })
    expect(got.acquired).toBe(true)
    const result = (await current.tool.execute({ action: 'present', pullRequest: 5 }, EXEC)) as {
      ok?: boolean
      reason?: string
    }
    expect(result.ok).toBe(false)
    expect(result.reason).toMatch(/lease/u)
    expect(current.api.calls.filter((call) => call.method === 'POST')).toHaveLength(0)
  })

  it('stops every monitor action before any external call for an unsupported tracker', async () => {
    const current = await harness()
    let tokens = 0
    const tool = buildMonitorTool({
      resolveRoot: () => current.root,
      gh: current.gh,
      git: current.git,
      token: () => {
        tokens += 1
        return Promise.resolve('app-token')
      },
      api: current.api,
      receipts: () => current.receipts,
      reviews: () => current.reviews,
      readConfig: () => ({
        ...parseBacklogConfig(undefined, current.root),
        repository: 'owner/repo',
        tracker: 'onedev',
      }),
      now: () => NOW,
    })
    const result = (await tool.execute({ action: 'present', pullRequest: 5 }, EXEC)) as {
      ok?: boolean
      reason?: string
      remedy?: string
    }
    expect(result.ok).toBe(false)
    expect(result.reason).toBe('tracker')
    expect(result.remedy).toMatch(/tracker/u)
    expect(tokens).toBe(0)
    expect(current.api.calls).toHaveLength(0)
  })

  it('does not publish a prepared base update after the checkout lock is lost', async () => {
    const { readCheckoutLock, releaseCheckoutLock, acquireCheckoutLock } = await import(
      '../src/host/state.ts'
    )
    let released = false
    const current = await harness({ mergeable: 'CONFLICTING' })
    await writePresentation(current.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    const { root } = current
    const lockGit = new Stub((command, args) =>
      command === 'git' && args[0] === 'rev-parse' ? ok('automation/impl/auth\n') : ok(),
    )
    await acquireCheckoutLock({
      root,
      job: 'monitor',
      runId: 'run-1',
      git: lockGit,
      ttlMs: 600_000,
      waitMs: 0,
      now: () => NOW,
    })
    let currentHead = HEAD
    const git = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'worktree' && args[1] === 'list') {
        return worktreeListing(root)
      }
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok('automation/impl/auth\n')
      }
      if (command === 'git' && args[0] === 'rev-parse') return ok(`${currentHead}\n`)
      if (command === 'git' && args[0] === 'remote' && args[1] === 'get-url') {
        return ok('https://github.com/owner/repo.git\n')
      }
      return ok()
    })
    const tool = buildMonitorTool({
      resolveRoot: () => root,
      gh: current.gh,
      git,
      token: () => Promise.resolve('app-token'),
      api: current.api,
      receipts: () => current.receipts,
      reviews: () => current.reviews,
      mergeGate: () => ({
        authorize: () => Promise.resolve({ ok: true as const }),
        baseUpdate: async () => {
          const lock = await readCheckoutLock(root)
          if (lock !== undefined) {
            await releaseCheckoutLock(root, lock.runId, lock.job, lock.attempt)
            released = true
          }
          currentHead = NEXT
          return { ok: true as const, head: NEXT, transition: 'updated' as const }
        },
      }),
      readConfig: () => ({ ...parseBacklogConfig(undefined, root), repository: 'owner/repo' }),
      now: () => NOW,
    })
    const result = (await tool.execute(
      { action: 'update', pullRequest: 5, runId: 'run-1' },
      EXEC,
    )) as { ok?: boolean; reason?: string }
    expect(released).toBe(true)
    expect(result.ok).toBe(false)
    expect(result.reason).toMatch(/lock/u)
    expect(git.calls.some((call) => call.args[0] === 'push')).toBe(false)
  })

  it('refuses an arbitrary child commit as a legacy archive successor', async () => {
    const current = await harness({
      headRefOid: NEXT,
      reviews: [
        {
          id: 5,
          user: { login: 'owner' },
          state: 'APPROVED',
          commit_id: HEAD,
          submitted_at: '2026-01-01T00:30:00.000Z',
        },
      ],
      comments: [
        {
          id: 123,
          user: { login: IDENTITY.appLogin, id: IDENTITY.appAccountId, type: 'Bot' },
          created_at: '2026-01-01T00:15:00.000Z',
          body: `The automation presented head ${HEAD} for the owner's review. Approve this commit with the standard GitHub review.`,
        },
      ],
    })
    await writePresentation(current.root, 5, {
      headSha: HEAD,
      presentedAt: '2026-01-01T00:00:00.000Z',
      commentId: 1,
    })
    await writeApproval(current.root, 5, {
      reviewId: 5,
      commitSha: HEAD,
      approvedAt: '2026-01-01T00:30:00.000Z',
    })
    await writeMonitorRecord(current.root, 5, {
      processedReviews: [5],
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: HEAD,
        h2: NEXT,
        archivedAt: '2026-01-01T01:45:00.000Z',
      },
    })
    const tool = buildMonitorTool({
      resolveRoot: () => current.root,
      gh: current.gh,
      git: new Stub((command, args) =>
        command === 'git' && args[0] === 'worktree' && args[1] === 'list'
          ? worktreeListing(current.root)
          : command === 'git' && args[0] === 'rev-list'
            ? ok(`${NEXT} ${HEAD}\n`)
            : ok(),
      ),
      token: () => Promise.resolve('app-token'),
      api: current.api,
      receipts: () => current.receipts,
      reviews: () => current.reviews,
      readConfig: () => ({
        ...parseBacklogConfig(undefined, current.root),
        repository: 'owner/repo',
      }),
      now: () => NOW,
    })
    const scanned = (await tool.execute({ action: 'scan' }, EXEC)) as {
      legacyConversions: unknown[]
      decisions: Array<{ action: string }>
    }
    expect(scanned.legacyConversions).toEqual([])
    expect(scanned.decisions[0]?.action).toBe('merge')
    expect(await readApproval(current.root, 5)).toMatchObject({ commitSha: HEAD, reviewId: 5 })
    expect(await readPresentation(current.root, 5)).toMatchObject({ headSha: HEAD })
    const refused = (await tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)) as {
      ok: boolean
      reason?: string
    }
    expect(refused.ok).toBe(false)
    expect(refused.reason).toMatch(/archive/u)
  })

  it('reconciles owner stage requests against full label history and current labels', async () => {
    const events = [
      {
        id: 1,
        event: 'labeled',
        label: { name: 'openspec-apply' },
        actor: { login: 'owner' },
        issue: { number: 7 },
        created_at: '2026-01-01T00:01:00.000Z',
      },
      {
        id: 2,
        event: 'unlabeled',
        label: { name: 'openspec-apply' },
        actor: { login: 'owner' },
        issue: { number: 7 },
        created_at: '2026-01-01T00:02:00.000Z',
      },
      {
        id: 3,
        event: 'labeled',
        label: { name: 'openspec-apply' },
        actor: { login: 'other' },
        issue: { number: 7 },
        created_at: '2026-01-01T00:03:00.000Z',
      },
      {
        id: 4,
        event: 'labeled',
        label: { name: 'openspec-explore' },
        actor: { login: 'owner' },
        issue: { number: 7 },
        created_at: '2026-01-01T00:04:00.000Z',
      },
    ]
    const current = await harness({
      apiHandler: (method, path) => {
        if (method === 'GET' && path.includes('/issues/events')) {
          return { status: 200, data: events }
        }
        if (method === 'GET' && /\/issues\/7$/u.test(path)) {
          return {
            status: 200,
            data: {
              number: 7,
              state: 'OPEN',
              labels: [{ name: 'openspec-apply' }, { name: 'openspec-explore' }],
            },
          }
        }
        return undefined
      },
    })
    const scanned = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      issueRequests: Array<Record<string, unknown>>
      deliveries: Array<Record<string, unknown>>
    }
    expect(scanned.issueRequests).toEqual([
      { issue: 7, stage: 'explore', eventId: '4', label: 'openspec-explore', actor: 'owner' },
    ])
    expect(scanned.deliveries).toHaveLength(1)
    expect(scanned.deliveries[0]?.error).toMatch(/session controller/u)

    events.push({
      id: 5,
      event: 'labeled',
      label: { name: 'openspec-apply' },
      actor: { login: 'owner' },
      issue: { number: 7 },
      created_at: '2026-01-01T00:05:00.000Z',
    })
    const advanced = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      issueRequests: Array<Record<string, unknown>>
      deliveries: Array<Record<string, unknown>>
    }
    expect(advanced.issueRequests).toEqual([
      { issue: 7, stage: 'apply', eventId: '5', label: 'openspec-apply', actor: 'owner' },
    ])
    expect(advanced.deliveries).toHaveLength(1)
  })

  it('records an owner apply request with the bound change so implementation selection can release the wait', async () => {
    const events = [
      {
        id: 21,
        event: 'labeled',
        label: { name: 'openspec-apply' },
        actor: { login: 'owner' },
        issue: { number: 7 },
        created_at: '2026-01-01T00:05:00.000Z',
      },
    ]
    const current = await harness({
      apiHandler: (method, path) => {
        if (method === 'GET' && path.includes('/issues/events')) {
          return { status: 200, data: events }
        }
        if (method === 'GET' && /\/issues\/7$/u.test(path)) {
          return {
            status: 200,
            data: { number: 7, state: 'OPEN', labels: [{ name: 'openspec-apply' }] },
          }
        }
        return undefined
      },
    })
    await writeIssueBinding(current.root, {
      version: 1,
      repository: 'owner/repo',
      issue: 7,
      checkout: current.root,
      taskId: 'task-7',
      sessionId: 'session-7',
      status: 'active',
      change: 'auth',
      participation: 'label-driven',
      stage: 'propose',
      stageHistory: [
        {
          stage: 'propose',
          event: 'event-propose',
          status: 'completed',
          at: '2026-01-01T00:00:00.000Z',
          change: 'auth',
        },
      ],
      deliveries: [],
      pendingWrites: [],
      replies: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })
    const prompts: string[] = []
    const tool = buildMonitorTool({
      resolveRoot: () => current.root,
      gh: current.gh,
      git: current.git,
      token: () => Promise.resolve('app-token'),
      api: current.api,
      receipts: () => current.receipts,
      reviews: () => current.reviews,
      readConfig: () => ({
        ...parseBacklogConfig(undefined, current.root),
        repository: 'owner/repo',
      }),
      now: () => NOW,
      sessions: () => ({
        prompt: (request) => {
          prompts.push(request.content[0]?.text ?? '')
          return Promise.resolve({ accepted: true as const })
        },
      }),
    })
    const scanned = (await tool.execute({ action: 'scan' }, EXEC)) as {
      deliveries: Array<Record<string, unknown>>
    }
    expect(scanned.deliveries).toMatchObject([{ issue: 7, stage: 'apply', status: 'confirmed' }])
    expect(prompts[0]).toContain('openspec-apply')
    const binding = await readIssueBinding(current.root, 7)
    expect(binding?.stageHistory.at(-1)).toMatchObject({
      stage: 'apply',
      event: '21',
      status: 'requested',
      change: 'auth',
    })
  })

  it('writes the Host-generated sessionId marker on the issue after confirming a stage delivery', async () => {
    const events = [
      {
        id: 31,
        event: 'labeled',
        label: { name: 'openspec-explore' },
        actor: { login: 'owner' },
        issue: { number: 7 },
        created_at: '2026-01-01T00:05:00.000Z',
      },
    ]
    const body = 'Owner description\n\n<!-- keep this unrelated marker -->'
    const current = await harness({
      apiHandler: (method, path) => {
        if (method === 'GET' && path.includes('/issues/events')) {
          return { status: 200, data: events }
        }
        if (method === 'GET' && /\/issues\/7$/u.test(path)) {
          return {
            status: 200,
            data: {
              number: 7,
              state: 'OPEN',
              body,
              labels: [{ name: 'openspec-explore' }],
            },
          }
        }
        return undefined
      },
    })
    await writeIssueBinding(current.root, {
      version: 1,
      repository: 'owner/repo',
      issue: 7,
      checkout: current.root,
      taskId: 'task-7',
      sessionId: 'session-7',
      status: 'active',
      change: 'auth',
      participation: 'label-driven',
      stageHistory: [],
      deliveries: [],
      pendingWrites: [],
      replies: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })
    const bodies = new Map<number, string>([[7, body]])
    const original = current.gh.run.bind(current.gh)
    current.gh.run = async (command, args) => {
      if (
        command === 'gh' &&
        args[0] === 'issue' &&
        args[1] === 'view' &&
        args.includes('--json')
      ) {
        const issue = Number(args[2])
        return ok(
          JSON.stringify({
            number: issue,
            body: bodies.get(issue) ?? '',
            labels: [],
          }),
        )
      }
      if (
        command === 'gh' &&
        args[0] === 'issue' &&
        args[1] === 'edit' &&
        args.includes('--body')
      ) {
        const index = args.indexOf('--body')
        bodies.set(Number(args[2]), args[index + 1] ?? '')
        return ok()
      }
      return original(command, args)
    }
    const prompts: string[] = []
    const tool = buildMonitorTool({
      resolveRoot: () => current.root,
      gh: current.gh,
      git: current.git,
      token: () => Promise.resolve('app-token'),
      api: current.api,
      receipts: () => current.receipts,
      reviews: () => current.reviews,
      readConfig: () => ({
        ...parseBacklogConfig(undefined, current.root),
        repository: 'owner/repo',
      }),
      now: () => NOW,
      sessions: () => ({
        prompt: (request) => {
          prompts.push(request.content[0]?.text ?? '')
          return Promise.resolve({ accepted: true as const })
        },
      }),
    })
    const scanned = (await tool.execute({ action: 'scan' }, EXEC)) as {
      deliveries: Array<Record<string, unknown>>
    }
    expect(scanned.deliveries).toMatchObject([
      { issue: 7, stage: 'explore', status: 'confirmed', marker: { action: 'updated' } },
    ])
    expect(prompts).toHaveLength(1)
    expect(bodies.get(7)).toContain('Owner description')
    expect(bodies.get(7)).toContain('<!-- keep this unrelated marker -->')
    expect(bodies.get(7)).toContain('<!-- dsh-studio:backlog-session sessionId=session-7 -->')
  })

  it('rejects a copied sessionId marker without prompting or replacing the original binding', async () => {
    const events = [
      {
        id: 32,
        event: 'labeled',
        label: { name: 'openspec-explore' },
        actor: { login: 'owner' },
        issue: { number: 7 },
        created_at: '2026-01-01T00:05:00.000Z',
      },
    ]
    const current = await harness({
      apiHandler: (method, path) => {
        if (method === 'GET' && path.includes('/issues/events')) {
          return { status: 200, data: events }
        }
        if (method === 'GET' && /\/issues\/7$/u.test(path)) {
          return {
            status: 200,
            data: {
              number: 7,
              state: 'OPEN',
              body: 'Owner description\n\n<!-- dsh-studio:backlog-session sessionId=session-other -->',
              labels: [{ name: 'openspec-explore' }],
            },
          }
        }
        return undefined
      },
    })
    await writeIssueBinding(current.root, {
      version: 1,
      repository: 'owner/repo',
      issue: 7,
      checkout: current.root,
      taskId: 'task-7',
      sessionId: 'session-7',
      status: 'active',
      change: 'auth',
      participation: 'label-driven',
      stageHistory: [],
      deliveries: [],
      pendingWrites: [],
      replies: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })
    const prompts: string[] = []
    const tool = buildMonitorTool({
      resolveRoot: () => current.root,
      gh: current.gh,
      git: current.git,
      token: () => Promise.resolve('app-token'),
      api: current.api,
      receipts: () => current.receipts,
      reviews: () => current.reviews,
      readConfig: () => ({
        ...parseBacklogConfig(undefined, current.root),
        repository: 'owner/repo',
      }),
      now: () => NOW,
      sessions: () => ({
        prompt: (request) => {
          prompts.push(request.content[0]?.text ?? '')
          return Promise.resolve({ accepted: true as const })
        },
      }),
    })
    const scanned = (await tool.execute({ action: 'scan' }, EXEC)) as {
      deliveries: Array<Record<string, unknown>>
    }
    expect(prompts).toEqual([])
    expect(String(scanned.deliveries[0]?.error)).toMatch(/sessionId marker/u)
    const binding = await readIssueBinding(current.root, 7)
    expect(binding).toMatchObject({
      status: 'suspended',
      sessionId: 'session-7',
      taskId: 'task-7',
    })
  })

  it('keeps proposal readiness pending until the plan and receipt verify on fetched main, then resumes', async () => {
    const TARGET = 'e'.repeat(40)
    const current = await harness({
      headRefName: 'automation/change/auth',
      body: 'Refs #5\n',
    })
    await writePresentation(current.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await writeApproval(current.root, 5, {
      reviewId: 5,
      commitSha: HEAD,
      approvedAt: APPROVED_AT,
    })
    await writeMonitorRecord(current.root, 5, {
      processedReviews: [5],
      coveredIssues: [5],
      change: 'auth',
      kind: 'proposal',
    } as never)
    let targetPlan = false
    let prMerged = false
    const originalGh = current.gh.run.bind(current.gh)
    current.gh.run = async (command, args) => {
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'list' && prMerged) return ok('[]')
      const result = await originalGh(command, args)
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'merge' && result.exitCode === 0) {
        prMerged = true
      }
      return result
    }
    const verifyCommits: string[] = []
    const originalVerify = current.receipts.verify
    current.receipts.verify = (input) => {
      verifyCommits.push(input.commit ?? '')
      if (input.commit === TARGET) {
        return Promise.resolve(
          targetPlan
            ? { ok: true as const, digest: 'b'.repeat(64), kind: 'adoption' }
            : {
                ok: false as const,
                reason: 'the signed receipt digest differs from the current whole-spec PASS digest',
              },
        )
      }
      return originalVerify(input)
    }
    const git = new Stub((command, args) => {
      if (command !== 'git') return ok()
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok('automation/change/auth\n')
      }
      if (args[0] === 'rev-parse' && args[1] === 'refs/remotes/origin/main') {
        return ok(`${TARGET}\n`)
      }
      if (args[0] === 'rev-parse') return ok(`${HEAD}\n`)
      if (args[0] === 'cat-file') {
        return targetPlan ? ok() : { exitCode: 1, stdout: '', stderr: 'missing' }
      }
      if (args[0] === 'merge-base') return ok()
      if (args[0] === 'remote' && args[1] === 'get-url') {
        return ok('https://github.com/owner/repo.git\n')
      }
      return ok()
    })
    const tool = buildMonitorTool({
      resolveRoot: () => current.root,
      gh: current.gh,
      git,
      token: () => Promise.resolve('app-token'),
      api: current.api,
      receipts: () => current.receipts,
      reviews: () => current.reviews,
      readConfig: () => ({
        ...parseBacklogConfig(undefined, current.root),
        repository: 'owner/repo',
      }),
      now: () => NOW,
    })
    const pending = (await tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)) as {
      ok: boolean
      reason?: string
    }
    expect(pending.ok).toBe(false)
    expect(pending.reason).toMatch(/readiness labels stay pending/u)
    expect(
      current.gh.calls.some((call) => call.args[0] === 'issue' && call.args[1] === 'edit'),
    ).toBe(false)
    expect((await readMonitorRecord(current.root, 5))?.mergedAt).toBeDefined()
    targetPlan = true
    const scanned = (await tool.execute({ action: 'scan' }, EXEC)) as {
      trackedReconciled: Array<Record<string, unknown>>
    }
    expect(scanned.trackedReconciled).toMatchObject([
      { pullRequest: 5, state: 'MERGED', transitions: [{ issue: 5, action: 'changed' }] },
    ])
    expect(verifyCommits).toContain(TARGET)
    expect(
      current.gh.calls.some(
        (call) =>
          call.args[0] === 'issue' &&
          call.args[1] === 'edit' &&
          call.args[2] === '5' &&
          call.args.includes('openspec-apply-ready'),
      ),
    ).toBe(true)
    expect((await readMonitorRecord(current.root, 5))?.completedIssueTransitions).toEqual([5])
  })

  it('refuses a merge whose pull-request body changed the covered issue set after approval', async () => {
    const current = await harness({
      headRefName: 'automation/change/auth',
      body: 'Refs #5\n',
    })
    await writePresentation(current.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    const approved = (await current.tool.execute({ action: 'approve', pullRequest: 5 }, EXEC)) as {
      ok: boolean
    }
    expect(approved.ok).toBe(true)
    const changedBody = 'Refs #5\nRefs #99\n'
    const original = current.gh.run.bind(current.gh)
    current.gh.run = async (command, args) => {
      const result = await original(command, args)
      if (
        command === 'gh' &&
        args[0] === 'pr' &&
        (args[1] === 'list' || args[1] === 'view') &&
        result.exitCode === 0
      ) {
        const data = JSON.parse(result.stdout) as unknown
        if (Array.isArray(data)) {
          for (const item of data) {
            if (typeof item === 'object' && item !== null && 'number' in item) {
              ;(item as Record<string, unknown>).body = changedBody
            }
          }
        } else if (typeof data === 'object' && data !== null) {
          ;(data as Record<string, unknown>).body = changedBody
        }
        return ok(JSON.stringify(data))
      }
      return result
    }
    const refused = (await current.tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)) as {
      ok?: boolean
    }
    expect(refused.ok).toBe(false)
    expect(current.gh.calls.some((call) => call.args[0] === 'pr' && call.args[1] === 'merge')).toBe(
      false,
    )
    expect(
      current.gh.calls.some((call) => call.args[0] === 'issue' && call.args[1] === 'edit'),
    ).toBe(false)
  })

  it('refuses completion labels for a tracked merge with a wrong head or changed body', async () => {
    const scenario = async (mergedHead: string, body: string) => {
      const current = await harness()
      await writeMonitorRecord(current.root, 5, {
        processedReviews: [5],
        coveredIssues: [7],
        change: 'auth',
        kind: 'implementation',
        archive: {
          change: 'auth',
          pullRequest: 5,
          h1: HEAD,
          h2: NEXT,
          verified: true as const,
          archivedAt: APPROVED_AT,
        },
      } as never)
      const gh = new Stub((command, args) => {
        if (command !== 'gh') return ok()
        if (args[0] === 'pr' && args[1] === 'list') return ok('[]')
        if (args[0] === 'pr' && args[1] === 'view') {
          return ok(
            JSON.stringify({
              state: 'MERGED',
              mergedAt: '2026-01-01T03:00:00.000Z',
              headRefName: 'automation/impl/auth',
              headRefOid: mergedHead,
              baseRefName: 'main',
              mergeCommit: { oid: 'd'.repeat(40) },
              author: { login: IDENTITY.appLogin, id: IDENTITY.appAccountId, type: 'Bot' },
              headRepository: { nameWithOwner: 'owner/repo' },
              baseRepository: { nameWithOwner: 'owner/repo' },
              body,
            }),
          )
        }
        return ok()
      })
      const tool = buildMonitorTool({
        resolveRoot: () => current.root,
        gh,
        git: current.git,
        token: () => Promise.resolve('app-token'),
        api: current.api,
        receipts: () => current.receipts,
        reviews: () => current.reviews,
        readConfig: () => ({
          ...parseBacklogConfig(undefined, current.root),
          repository: 'owner/repo',
        }),
        now: () => NOW,
      })
      const scanned = (await tool.execute({ action: 'scan' }, EXEC)) as {
        trackedReconciled: Array<Record<string, unknown>>
      }
      expect(scanned.trackedReconciled).toEqual([
        expect.objectContaining({ pullRequest: 5, state: 'PENDING' }),
      ])
      expect(gh.calls.some((call) => call.args[0] === 'issue' && call.args[1] === 'edit')).toBe(
        false,
      )
    }
    await scenario(HEAD, 'Refs #7\n')
    await scenario(NEXT, 'Refs #99\n')
  })

  it('refuses a merge when the standing H1 approval is dismissed while the base is fetched', async () => {
    const reviews: Array<Record<string, unknown>> = [
      {
        id: 5,
        user: { login: 'owner' },
        state: 'APPROVED',
        commit_id: HEAD,
        submitted_at: APPROVED_AT,
      },
    ]
    const current = await harness({
      headRefOid: NEXT,
      reviews,
      body: 'Refs #7\n',
    })
    await writePresentation(current.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await writeApproval(current.root, 5, {
      reviewId: 5,
      commitSha: HEAD,
      approvedAt: APPROVED_AT,
    })
    await writeMonitorRecord(current.root, 5, {
      processedReviews: [5],
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: HEAD,
        h2: NEXT,
        verified: true as const,
        archivedAt: APPROVED_AT,
        reviewId: 5,
      },
    })
    const git = new Stub((command, args) => {
      if (command !== 'git') return ok()
      if (args[0] === 'worktree' && args[1] === 'list') return worktreeListing(current.root)
      if (args[0] === 'fetch') {
        const archiveHead = reviews.find((review) => review['commit_id'] === HEAD)
        if (archiveHead !== undefined) archiveHead.state = 'DISMISSED'
        return ok()
      }
      const archive = archiveSuccessorGitResult(args)
      if (archive !== undefined) return archive
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok('automation/impl/auth\n')
      }
      if (args[0] === 'rev-parse' && args[1] === 'refs/heads/automation/impl/auth') {
        return ok(`${NEXT}\n`)
      }
      if (args[0] === 'rev-parse' && args[1] === 'refs/remotes/origin/main') {
        return ok(`${HEAD}\n`)
      }
      if (args[0] === 'rev-parse') return ok(`${NEXT}\n`)
      return ok()
    })
    const tool = buildMonitorTool({
      resolveRoot: () => current.root,
      gh: current.gh,
      git,
      token: () => Promise.resolve('app-token'),
      api: current.api,
      receipts: () => current.receipts,
      reviews: () => current.reviews,
      mergeGate: () => ({
        authorize: () => Promise.resolve({ ok: true as const }),
        baseUpdate: () =>
          Promise.resolve({ ok: true as const, head: NEXT, transition: 'no-op' as const }),
      }),
      readConfig: () => ({
        ...parseBacklogConfig(undefined, current.root),
        repository: 'owner/repo',
      }),
      now: () => NOW,
    })
    const refused = (await tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)) as {
      ok?: boolean
      reason?: string
    }
    expect(refused.ok).toBe(false)
    expect(refused.reason).toMatch(/authorization changed/u)
    expect(current.gh.calls.some((call) => call.args[0] === 'pr' && call.args[1] === 'merge')).toBe(
      false,
    )
  })

  it('requests open pull requests beyond the first hundred from GitHub', async () => {
    const current = await harness()
    await current.tool.execute({ action: 'scan' }, EXEC)
    const listCall = current.gh.calls.find(
      (call) => call.args[0] === 'pr' && call.args[1] === 'list',
    )
    expect(listCall?.args).toContain('1000')
  })

  it('never asks gh for the unsupported baseRepository field and still verifies the repository pair', async () => {
    const current = await harness({ headRefName: 'automation/change/auth' })
    const original = current.gh.run.bind(current.gh)
    current.gh.run = async (command, args) => {
      if (
        command === 'gh' &&
        args[0] === 'pr' &&
        (args[1] === 'list' || args[1] === 'view') &&
        args.includes('--json')
      ) {
        const fields = args[args.indexOf('--json') + 1] ?? ''
        expect(fields.split(',')).not.toContain('baseRepository')
      }
      const result = await original(command, args)
      if (
        command === 'gh' &&
        args[0] === 'pr' &&
        (args[1] === 'list' || args[1] === 'view') &&
        result.exitCode === 0
      ) {
        const data = JSON.parse(result.stdout) as unknown
        const strip = (entry: unknown): void => {
          if (typeof entry === 'object' && entry !== null) {
            delete (entry as Record<string, unknown>).baseRepository
          }
        }
        if (Array.isArray(data)) data.forEach(strip)
        else strip(data)
        return ok(JSON.stringify(data))
      }
      return result
    }
    await writePresentation(current.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    const scanned = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(scanned.decisions[0]?.action).toBe('approve')
    await writeApproval(current.root, 5, {
      reviewId: 5,
      commitSha: HEAD,
      approvedAt: APPROVED_AT,
    })
    await writeMonitorRecord(current.root, 5, { processedReviews: [5] })
    const merged = (await current.tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)) as {
      ok: boolean
    }
    expect(merged.ok).toBe(true)
  })

  it('resumes an old H2 approval wait from proven H1 evidence without a second approval', async () => {
    const current = await harness({
      headRefOid: NEXT,
      reviews: [
        {
          id: 5,
          user: { login: 'owner' },
          state: 'APPROVED',
          commit_id: HEAD,
          submitted_at: '2026-01-01T00:50:00.000Z',
        },
      ],
      comments: [
        {
          id: 123,
          user: { login: IDENTITY.appLogin, id: IDENTITY.appAccountId, type: 'Bot' },
          created_at: '2026-01-01T00:40:00.000Z',
          body: `The automation presented head ${HEAD} for the owner's review. Approve this commit with the standard GitHub review.`,
        },
      ],
    })
    await writePresentation(current.root, 5, {
      headSha: NEXT,
      presentedAt: '2026-01-01T01:30:00.000Z',
      commentId: 999,
    })
    await writeMonitorRecord(current.root, 5, {
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: HEAD,
        h2: NEXT,
        archivedAt: '2026-01-01T01:45:00.000Z',
      },
    })
    const tool = buildMonitorTool({
      resolveRoot: () => current.root,
      gh: current.gh,
      git: new Stub((command, args) =>
        command === 'git' && args[0] === 'worktree' && args[1] === 'list'
          ? worktreeListing(current.root)
          : command === 'git'
            ? (archiveSuccessorGitResult(args) ?? ok(''))
            : ok(''),
      ),
      token: () => Promise.resolve('app-token'),
      api: current.api,
      receipts: () => current.receipts,
      reviews: () => current.reviews,
      readConfig: () => ({
        ...parseBacklogConfig(undefined, current.root),
        repository: 'owner/repo',
      }),
      now: () => NOW,
    })
    const scanned = (await tool.execute({ action: 'scan' }, EXEC)) as {
      legacyConversions: Array<Record<string, unknown>>
      decisions: Array<{ action: string }>
    }
    expect(scanned.legacyConversions).toMatchObject([
      { pullRequest: 5, verified: true, h1: HEAD, h2: NEXT, h1ReviewId: 5 },
    ])
    expect(await readPresentation(current.root, 5)).toMatchObject({
      headSha: NEXT,
      commentId: 999,
    })
    expect(await readApproval(current.root, 5)).toBeUndefined()
    expect(scanned.decisions[0]?.action).toBe('merge')
  })

  it('resumes only the failed label transition on the next scan after a confirmed proposal merge', async () => {
    const current = await harness({
      headRefName: 'automation/change/auth',
      body: 'Refs #5\nRefs #6\n',
    })
    await writePresentation(current.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await writeApproval(current.root, 5, {
      reviewId: 5,
      commitSha: HEAD,
      approvedAt: APPROVED_AT,
    })
    await writeMonitorRecord(current.root, 5, { processedReviews: [5] })
    let failSix = true
    let mergedNow = false
    const original = current.gh.run.bind(current.gh)
    current.gh.run = async (command, args) => {
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'list' && mergedNow) return ok('[]')
      if (
        command === 'gh' &&
        args[0] === 'issue' &&
        args[1] === 'edit' &&
        args[2] === '6' &&
        failSix
      ) {
        failSix = false
        current.gh.calls.push({ args: [...args] })
        return { exitCode: 1, stdout: '', stderr: 'temporary label failure' }
      }
      const result = await original(command, args)
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'merge' && result.exitCode === 0) {
        mergedNow = true
      }
      return result
    }
    const merged = (await current.tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)) as {
      ok: boolean
      transitions: Array<Record<string, unknown>>
    }
    expect(merged.ok).toBe(true)
    expect(merged.transitions).toEqual([
      { issue: 5, action: 'changed' },
      { issue: 6, error: expect.stringContaining('temporary label failure') },
    ])
    expect((await readMonitorRecord(current.root, 5))?.completedIssueTransitions).toEqual([5])
    const scansBefore = current.gh.calls.filter(
      (call) => call.args[0] === 'issue' && call.args[1] === 'edit' && call.args[2] === '5',
    ).length
    const scanned = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      trackedReconciled: Array<Record<string, unknown>>
    }
    expect(scanned.trackedReconciled).toMatchObject([
      {
        pullRequest: 5,
        state: 'MERGED',
        transitions: [
          { issue: 5, action: 'already-completed' },
          { issue: 6, action: 'changed' },
        ],
      },
    ])
    expect(
      current.gh.calls.filter(
        (call) => call.args[0] === 'issue' && call.args[1] === 'edit' && call.args[2] === '5',
      ).length,
    ).toBe(scansBefore)
    expect((await readMonitorRecord(current.root, 5))?.completedIssueTransitions).toEqual([5, 6])
  })
})
