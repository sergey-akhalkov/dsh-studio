import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { verifyWholeSpecRecord } from '../../plugin-workflows/src/host/adoption.ts'
import { createAutomationReceiptService } from '../../plugin-workflows/src/host/automation-receipt.ts'
import {
  currentSpecDigest,
  scopedCurrentWorktreeDigest,
} from '../../plugin-workflows/src/host/evidence.ts'
import { defaultGit } from '../../plugin-workflows/src/host/git.ts'
import { HostAuth } from '../../plugin-workflows/src/host/host-auth.ts'
import { evaluateIntegrationReadiness } from '../../plugin-workflows/src/host/integration-readiness.ts'
import { readLaneHandoffWithReservations } from '../../plugin-workflows/src/host/lane-handoff.ts'
import {
  mergeStateStatusOf,
  readMergeState,
  verifyIntegrationCoverage,
} from '../../plugin-workflows/src/host/merge-authorization.ts'
import { issueAdoptionReceipt, readReceipt } from '../../plugin-workflows/src/host/receipts.ts'
import { summaries as reviewSummaries } from '../../plugin-workflows/src/host/review-status.ts'
import { readExpectedConformance } from '../../plugin-workflows/src/host/spec-conformance.ts'
import { taskIdOf } from '../../plugin-workflows/src/host/tasks.ts'
import type { CommandResult, CommandRunner } from '../src/host/command.ts'
import { parseBacklogConfig } from '../src/host/config.ts'
import type { GithubApi } from '../src/host/github.ts'
import {
  type AutomationReceiptApi,
  commitArchive,
  dispatchLanes,
  prepareArchive,
  type ReviewStatusApi,
  seedChangeSpecPass,
  writeCloseoutPlan,
} from '../src/host/implementation.ts'
import { buildMonitorTool } from '../src/host/monitor.ts'
import {
  acquireCheckoutLock,
  appendJournalEntry,
  readMonitorRecord,
  writeClaimRecord,
  writeIdentity,
  writePresentation,
  writeTaskBinding,
} from '../src/host/state.ts'

const NOW = Date.parse('2026-01-01T12:00:00.000Z')
const PRESENTED_AT = '2026-01-01T00:00:00.000Z'
const APPROVED_AT = '2026-01-01T01:00:00.000Z'
const IDENTITY = {
  appLogin: 'dsh-agent[bot]',
  appAccountId: 4242,
  ownerLogin: 'owner',
  monitorLogin: 'dsh-agent[bot]',
}
const AUTH = HostAuth.fromKey(Buffer.from('d'.repeat(64), 'hex'))
const EXEC = {
  agent: { session: { id: 'session-1', header: { cwd: '' } } },
} as Record<string, unknown>

const MAIN_SPEC = `# auth Specification

## Purpose
Test.

## Requirements

### Requirement: Existing

Existing body.

### Requirement: Changed

Old body.
`

const DELTA = `## MODIFIED Requirements

### Requirement: Changed

New body.

## ADDED Requirements

### Requirement: Added

Added body.
`

const EXPECTED = `# auth Specification

## Purpose
Test.

## Requirements

### Requirement: Existing

Existing body.

### Requirement: Changed

New body.

### Requirement: Added

Added body.
`

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

function ok(stdout = ''): CommandResult {
  return { exitCode: 0, stdout, stderr: '' }
}

function gitSync(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
  }).trim()
}

async function write(root: string, path: string, text: string): Promise<void> {
  const file = join(root, ...path.split('/'))
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, text, 'utf8')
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

class Api implements GithubApi {
  constructor(private readonly state: { readonly head: () => string }) {}

  async request<T>(request: {
    readonly method: string
    readonly path: string
  }): Promise<{ readonly status: number; readonly data: T }> {
    const path = request.path
    if (request.method === 'GET' && path.includes('/reviews')) {
      return {
        status: 200,
        data: [
          {
            id: 5,
            user: { login: 'owner' },
            state: 'APPROVED',
            commit_id: this.state.head(),
            submitted_at: APPROVED_AT,
            body: '',
          },
        ] as T,
      }
    }
    if (request.method === 'GET' && /\/issues\/\d+\/comments/u.test(path)) {
      return { status: 200, data: [] as T }
    }
    if (request.method === 'GET' && /\/pulls\/\d+\/comments/u.test(path)) {
      return { status: 200, data: [] as T }
    }
    if (request.method === 'GET' && path.includes('/check-runs')) {
      return {
        status: 200,
        data: {
          total_count: 1,
          check_runs: [{ id: 1, name: 'ci', status: 'completed', conclusion: 'success' }],
        } as T,
      }
    }
    if (request.method === 'GET' && path.includes('/issues/events')) {
      return { status: 200, data: [] as T }
    }
    if (request.method === 'POST' && path.includes('/comments')) {
      return { status: 201, data: { id: 71 } as T }
    }
    return { status: 404, data: {} as T }
  }
}

describe('dedicated change worktree evidence', () => {
  it('rebinds only the current whole-spec PASS and keeps a local record authoritative', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'backlog-change-evidence-guard-'))
    cleanups.push(async () => {
      await rm(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    })
    const root = join(parent, 'root')
    const workspace = join(parent, 'worktree')
    await mkdir(root, { recursive: true })
    await mkdir(workspace, { recursive: true })
    const digest = 'a'.repeat(64)
    await write(
      root,
      '.dsh/workflows/records/spec-review/auth/spec.json',
      `${JSON.stringify({
        rule: 'spec-review',
        change: 'auth',
        phase: 'spec',
        scope: 'whole',
        digest,
        verdict: 'PASS',
        findings: [],
        workspace: root,
        reviewedWorktree: root,
        reviewedRevision: digest,
        runId: 'run-spec-1',
        target: { provider: 'codex-subagent' },
        time: '2026-01-01T00:00:00.000Z',
      })}\n`,
    )
    await write(
      root,
      '.dsh/workflows/records/integration-review/auth/integration.json',
      '{"verdict":"PASS"}\n',
    )
    const receipts: AutomationReceiptApi = {
      verify: () => Promise.resolve({ ok: false, reason: 'not used' }),
      planDigest: () => Promise.resolve(digest),
      issue: () => Promise.resolve({ ok: false, reason: 'not used' }),
    }
    await expect(
      seedChangeSpecPass({
        root,
        workspace,
        change: 'auth',
        commit: 'b'.repeat(40),
        receipts,
      }),
    ).resolves.toBe(true)
    const recordPath = join(
      workspace,
      '.dsh',
      'workflows',
      'records',
      'spec-review',
      'auth',
      'spec.json',
    )
    const canonicalWorkspace = await realpath(workspace)
    const seeded = JSON.parse(await readFile(recordPath, 'utf8')) as Record<string, unknown>
    expect(seeded).toMatchObject({
      digest,
      verdict: 'PASS',
      runId: 'run-spec-1',
      workspace: canonicalWorkspace,
      reviewedWorktree: canonicalWorkspace,
      reviewedRevision: digest,
    })
    await expect(
      readFile(
        join(
          workspace,
          '.dsh',
          'workflows',
          'records',
          'integration-review',
          'auth',
          'integration.json',
        ),
        'utf8',
      ),
    ).rejects.toThrow()
    await writeFile(recordPath, '{"local":"findings","verdict":"FINDINGS"}\n', 'utf8')
    await expect(
      seedChangeSpecPass({
        root,
        workspace,
        change: 'auth',
        commit: 'b'.repeat(40),
        receipts,
      }),
    ).resolves.toBe(false)
    await expect(readFile(recordPath, 'utf8')).resolves.toBe(
      '{"local":"findings","verdict":"FINDINGS"}\n',
    )
    await rm(recordPath)
    await expect(
      seedChangeSpecPass({
        root,
        workspace,
        change: 'auth',
        commit: 'b'.repeat(40),
        receipts: {
          ...receipts,
          planDigest: () => Promise.resolve('c'.repeat(64)),
        },
      }),
    ).resolves.toBe(false)
    await expect(readFile(recordPath, 'utf8')).rejects.toThrow()
  })

  it('carries the whole-spec PASS, signs H1 in the change worktree, and archives through the shared services', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'backlog-change-evidence-'))
    cleanups.push(async () => {
      await rm(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    })
    const root = join(parent, 'repo')
    const workspace = join(parent, `${basename(root)}-change-auth`)
    await mkdir(root, { recursive: true })
    gitSync(root, 'init', '-b', 'main')
    gitSync(root, 'config', 'user.name', 'change-evidence-test')
    gitSync(root, 'config', 'user.email', 'change-evidence-test@example.test')
    gitSync(root, 'config', 'core.autocrlf', 'false')
    await write(root, '.gitignore', '.dsh/\n')
    await write(root, 'package.json', '{"version":"6.1.0"}\n')
    await write(root, 'openspec/specs/auth/spec.md', MAIN_SPEC)
    await write(
      root,
      'openspec/changes/auth/.openspec.yaml',
      'schema: spec-driven\ncreated: 2026-01-01\n',
    )
    await write(root, 'openspec/changes/auth/proposal.md', 'Fixes #7\n\n## Why\nTest evidence.\n')
    await write(root, 'openspec/changes/auth/design.md', '# Design\n')
    await write(
      root,
      'openspec/changes/auth/tasks.md',
      '# Tasks\n\n## 1. Runtime (lane 1, owns `src/**`)\n\n- [ ] 1.1 Add the engine\n',
    )
    await write(root, 'openspec/changes/auth/specs/auth/spec.md', DELTA)
    gitSync(root, 'add', '-A')
    gitSync(root, 'commit', '-m', 'proposal plan on main')
    const baseSha = gitSync(root, 'rev-parse', 'HEAD')
    gitSync(root, 'update-ref', 'refs/remotes/origin/main', baseSha)

    const digest = await currentSpecDigest(root, 'auth')
    if (digest === undefined) throw new Error('missing whole-spec digest')
    const rootRecord = join(
      root,
      '.dsh',
      'workflows',
      'records',
      'spec-review',
      'auth',
      'spec.json',
    )
    await write(
      root,
      '.dsh/workflows/records/spec-review/auth/spec.json',
      `${JSON.stringify(
        {
          definition: 'spec-review',
          rule: 'spec-review',
          change: 'auth',
          phase: 'spec',
          scope: 'whole',
          digest,
          verdict: 'PASS',
          findings: [],
          workspace: root,
          reviewedWorktree: root,
          reviewedRevision: digest,
          target: { provider: 'codex-subagent' },
          reviewer: 'codex',
          time: '2026-01-01T00:00:00.000Z',
          settledAt: '2026-01-01T00:00:01.000Z',
        },
        null,
        2,
      )}\n`,
    )
    await issueAdoptionReceipt(root, 'auth', digest, AUTH, NOW - 1000)
    await writeTaskBinding(root, { checkout: root, jobs: {} })
    await writeIdentity(root, IDENTITY)
    await writeClaimRecord(root, {
      change: 'auth',
      ref: 'refs/heads/automation/claim/auth',
      sha: baseSha,
      runId: 'run-1',
      attempt: `claim-auth-${baseSha.slice(0, 8)}`,
      acquiredAt: NOW,
      expiresAt: NOW + 600_000,
      refSha: baseSha,
    })
    await appendJournalEntry(root, {
      kind: 'reservation',
      key: `run-1/auth/${baseSha}`,
      phase: 'confirmed',
      runId: 'run-1',
      change: 'auth',
      data: { sha: baseSha },
    })
    let pushed = 0
    const realGit: CommandRunner = {
      async run(command, args, options) {
        if (command !== 'git') return { exitCode: 1, stdout: '', stderr: 'not git' }
        if (args[0] === 'fetch') return ok()
        if (args[0] === 'push') {
          pushed += 1
          return ok()
        }
        if (args[0] === 'remote' && args[1] === 'get-url') {
          return ok('https://github.com/owner/repo.git\n')
        }
        if (args[0] === 'ls-remote') {
          const head = gitSync(workspace, 'rev-parse', 'HEAD')
          return ok(`${head}\trefs/heads/automation/impl/auth\n`)
        }
        try {
          const stdout = execFileSync('git', [...args], {
            cwd: options?.cwd ?? root,
            encoding: 'utf8',
            windowsHide: true,
            env: options?.env,
          })
          return ok(stdout)
        } catch (error) {
          return {
            exitCode: 1,
            stdout: '',
            stderr: error instanceof Error ? error.message : String(error),
          }
        }
      },
    }
    const lock = await acquireCheckoutLock({
      root,
      job: 'implementation',
      runId: 'run-1',
      git: realGit,
      ttlMs: 600_000,
      waitMs: 0,
      now: () => NOW,
    })
    expect(lock.acquired).toBe(true)
    const receipts = createAutomationReceiptService({
      auth: () => Promise.resolve(AUTH),
      runGit: defaultGit,
      validate: () => Promise.resolve({ ok: true, detail: '' }),
    })
    const dispatches = await dispatchLanes({
      root,
      change: 'auth',
      git: realGit,
      sha: baseSha,
      lanes: ['1. Runtime (lane 1, owns `src/**`)'],
      runId: 'run-1',
      receipts,
      now: NOW,
      clock: () => NOW,
    })
    expect(dispatches).toHaveLength(1)
    expect(
      await readFile(join(workspace, 'openspec', 'changes', 'auth', 'tasks.md'), 'utf8'),
    ).toContain('- [ ] 1.1 Add the engine')
    const seeded = JSON.parse(
      await readFile(
        join(workspace, '.dsh', 'workflows', 'records', 'spec-review', 'auth', 'spec.json'),
        'utf8',
      ),
    ) as Record<string, unknown>
    expect(seeded).toMatchObject({
      rule: 'spec-review',
      change: 'auth',
      digest,
      verdict: 'PASS',
      reviewedRevision: digest,
    })
    expect(seeded['workspace']).not.toBe(root)
    expect(String(seeded['reviewedWorktree']).toLowerCase()).toContain('change-auth')
    expect(seeded['workspace']).toBe(seeded['reviewedWorktree'])
    await expect(readFile(rootRecord, 'utf8')).resolves.toContain(digest)
    await expect(
      readFile(
        join(
          workspace,
          '.dsh',
          'workflows',
          'records',
          'integration-review',
          'auth',
          'integration.json',
        ),
        'utf8',
      ),
    ).rejects.toThrow()

    // Simulate the completed lane delivery on the dedicated implementation branch.
    const taskId = taskIdOf('Add the engine')
    await write(
      workspace,
      'openspec/changes/auth/tasks.md',
      '# Tasks\n\n## 1. Runtime (lane 1, owns `src/**`)\n\n- [x] 1.1 Add the engine\n',
    )
    await write(
      workspace,
      `openspec/changes/auth/reviews/${taskId}.json`,
      `${JSON.stringify(
        {
          rule: 'task-review',
          change: 'auth',
          scope: 'task',
          taskId,
          digest: 'a'.repeat(64),
          verdict: 'PASS',
          findings: [],
          target: { provider: 'codex-subagent' },
          time: '2026-01-01T01:30:00.000Z',
        },
        null,
        2,
      )}\n`,
    )
    await write(workspace, 'src/engine.ts', 'export const engine = 1\n')
    gitSync(workspace, 'add', '-A')
    gitSync(workspace, 'commit', '-m', 'implement auth')
    const h1 = gitSync(workspace, 'rev-parse', 'HEAD')
    const specDigest = await currentSpecDigest(workspace, 'auth')
    if (specDigest === undefined) throw new Error('missing current spec digest')
    const scopeDigest = await scopedCurrentWorktreeDigest(workspace, 'auth', specDigest, defaultGit)
    if (scopeDigest === undefined) throw new Error('missing scoped digest')
    const derived = await readExpectedConformance(join(workspace, 'openspec', 'changes', 'auth'))
    if (!derived.ok) throw new Error(derived.error)
    const conformance = derived.expected.ids.map((id) => ({
      id,
      status: 'met',
      evidence: 'src/engine.ts; vitest',
    }))
    await write(
      workspace,
      '.dsh/workflows/lane-handoff/auth.json',
      `${JSON.stringify(
        {
          version: 1,
          change: 'auth',
          lanes: [{ lane: 'auth#1', head: h1 }],
        },
        null,
        2,
      )}\n`,
    )
    const reviews: ReviewStatusApi = {
      summaries: (target, changes) => reviewSummaries(target, changes, { runGit: defaultGit }),
      integrationPass: async (target, change) => {
        const plan = await readFile(
          join(target, 'openspec', 'changes', change, 'tasks.md'),
          'utf8',
        ).catch(() => undefined)
        if (plan === undefined || !/\[[xX]\]/u.test(plan) || /\[ \]/u.test(plan)) return true
        return (
          await verifyIntegrationCoverage({
            workspace: target,
            change,
            runGit: defaultGit,
            allowScopedHeadAdvance: true,
          })
        ).ok
      },
      integrationStatus: async (target, change) => {
        const handoff = await readLaneHandoffWithReservations(target, change)
        const readiness = !handoff.ok
          ? {
              ready: false,
              state: 'unverifiable' as const,
              detail: handoff.reason,
              remedy: 'repair the lane handoff and retry',
            }
          : await evaluateIntegrationReadiness({
              workspace: target,
              change,
              lanes: handoff.deliveries,
              runGit: defaultGit,
            })
        const merge = await readMergeState(target, change).catch(() => undefined)
        const conversion = mergeStateStatusOf(merge)
        return {
          readiness:
            conversion.detail === undefined
              ? readiness
              : {
                  ...readiness,
                  ready: false,
                  detail:
                    readiness.detail === ''
                      ? conversion.detail
                      : `${readiness.detail}; ${conversion.detail}`,
                  remedy: conversion.remedy ?? readiness.remedy,
                },
          state: conversion.state,
          ...(conversion.conflictAt === undefined ? {} : { conflictAt: conversion.conflictAt }),
        }
      },
    }
    const state = { head: h1 }
    const api = new Api({ head: () => state.head })
    const gh = new Stub((command, args) => {
      if (command !== 'gh') return ok()
      if (args[0] === 'pr' && args[1] === 'list') {
        return ok(
          JSON.stringify([
            {
              number: 5,
              headRefName: 'automation/impl/auth',
              headRefOid: state.head,
              baseRefName: 'main',
              author: { login: IDENTITY.appLogin, id: IDENTITY.appAccountId, type: 'Bot' },
              headRepositoryOwner: { login: 'owner' },
              headRepository: { nameWithOwner: 'owner/repo' },
              baseRepository: { nameWithOwner: 'owner/repo' },
              mergeable: 'MERGEABLE',
              body: 'Refs #7\n',
            },
          ]),
        )
      }
      if (args[0] === 'pr' && args[1] === 'view') {
        return ok(
          JSON.stringify({
            headRefName: 'automation/impl/auth',
            headRefOid: state.head,
            baseRefName: 'main',
            state: 'OPEN',
            reviews: [
              {
                id: 5,
                author: { login: 'owner' },
                state: 'APPROVED',
                commit: { oid: h1 },
                submittedAt: APPROVED_AT,
              },
            ],
            author: { login: IDENTITY.appLogin, id: IDENTITY.appAccountId, type: 'Bot' },
            headRepository: { nameWithOwner: 'owner/repo' },
            headRepositoryOwner: { login: 'owner' },
            statusCheckRollup: [
              { __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' },
            ],
          }),
        )
      }
      if (args[0] === 'api') return ok('[]')
      return ok()
    })
    const config = { ...parseBacklogConfig(undefined, root), repository: 'owner/repo' }
    await writePresentation(root, 5, {
      headSha: h1,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    const monitor = buildMonitorTool({
      resolveRoot: () => root,
      gh,
      git: realGit,
      token: () => Promise.resolve('app-token'),
      api,
      receipts: () => receipts as unknown as AutomationReceiptApi,
      reviews: () => reviews,
      readConfig: () => config,
      now: () => NOW,
    })
    const scanned = (await monitor.execute(
      { action: 'scan', runId: 'run-monitor' },
      { ...EXEC, agent: { session: { id: 'session-1', header: { cwd: root } } } } as never,
    )) as {
      decisions?: Array<{ action: string; reasons?: string[] }>
    }
    expect(scanned.decisions?.[0]?.action).toBe('approve')
    expect((await reviews.integrationStatus?.(workspace, 'auth'))?.readiness).toEqual({
      ready: true,
      state: 'ready',
      detail: '',
      remedy: '',
    })
    const approved = (await monitor.execute(
      { action: 'approve', pullRequest: 5, runId: 'run-monitor' },
      { ...EXEC, agent: { session: { id: 'session-1', header: { cwd: root } } } } as never,
    )) as { ok: boolean; reason?: string }
    expect(approved).toMatchObject({ ok: true })
    const receipt = await readReceipt(workspace, 'auth', AUTH)
    expect(receipt).toMatchObject({ kind: 'adoption', change: 'auth', digest })
    expect(await verifyWholeSpecRecord(workspace, 'auth')).toMatchObject({ ok: true })
    const waiting = (await monitor.execute(
      { action: 'scan', runId: 'run-monitor-2' },
      { ...EXEC, agent: { session: { id: 'session-1', header: { cwd: root } } } } as never,
    )) as { decisions?: Array<{ action: string; reasons?: string[] }> }
    expect(waiting.decisions?.[0]?.action).toBe('review')
    await write(
      workspace,
      '.dsh/workflows/records/integration-review/auth/integration.json',
      `${JSON.stringify(
        {
          rule: 'integration-review',
          change: 'auth',
          phase: 'integration',
          scope: 'whole',
          digest: scopeDigest,
          scopeDigest,
          workspace,
          reviewedWorktree: workspace,
          reviewedRevision: h1,
          reviewedHead: h1,
          verdict: 'PASS',
          findings: [],
          conformance,
          target: { provider: 'codex-subagent' },
          time: '2026-01-01T02:00:00.000Z',
        },
        null,
        2,
      )}\n`,
    )
    await writeCloseoutPlan(root, 'auth', [7])
    const prepared = await prepareArchive({
      root,
      change: 'auth',
      pullRequest: 5,
      git: realGit,
      gh,
      receipts,
      reviews,
      runId: 'run-1',
      token: 'token',
      now: NOW,
      clock: () => NOW,
    })
    if (!prepared.ok) throw new Error(`prepareArchive failed: ${prepared.reason}`)
    expect(prepared).toMatchObject({ ok: true, h1 })
    await mkdir(join(workspace, 'openspec', 'changes', 'archive'), { recursive: true })
    gitSync(workspace, 'mv', 'openspec/changes/auth', 'openspec/changes/archive/2026-01-01-auth')
    await write(workspace, 'openspec/specs/auth/spec.md', EXPECTED)
    const committed = await commitArchive({
      root,
      change: 'auth',
      pullRequest: 5,
      git: realGit,
      gh,
      receipts,
      reviews,
      runId: 'run-1',
      token: 'token',
      h1,
      now: NOW,
      clock: () => NOW,
    })
    if (!committed.ok) throw new Error(`commitArchive failed: ${committed.reason}`)
    expect(committed).toMatchObject({ ok: true })
    expect(committed.h2).not.toBe(h1)
    expect(pushed).toBeGreaterThan(0)
    expect((await readMonitorRecord(root, 5))?.archive).toMatchObject({
      change: 'auth',
      h1,
      h2: committed.h2,
    })
    expect(await readReceipt(workspace, 'auth', AUTH)).toBeDefined()
    await expect(readFile(rootRecord, 'utf8')).resolves.toContain(digest)
    await expect(
      readFile(
        join(
          root,
          '.dsh',
          'workflows',
          'records',
          'integration-review',
          'auth',
          'integration.json',
        ),
        'utf8',
      ),
    ).rejects.toThrow()
  })
})
