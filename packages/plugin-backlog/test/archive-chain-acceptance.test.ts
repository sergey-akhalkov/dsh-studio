import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  currentSpecDigest,
  scopedCurrentWorktreeDigest,
} from '../../plugin-workflows/src/host/evidence.ts'
import { defaultGit } from '../../plugin-workflows/src/host/git.ts'
import {
  authorizeMerge,
  runManagedBaseUpdate,
  verifyIntegrationCoverage,
} from '../../plugin-workflows/src/host/merge-authorization.ts'
import { readExpectedConformance } from '../../plugin-workflows/src/host/spec-conformance.ts'
import { taskIdOf } from '../../plugin-workflows/src/host/tasks.ts'
import { acceptedMonitorApproval, type MonitorEntry, planMonitor } from '../src/host/monitor.ts'

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

function git(root: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
}

async function write(root: string, path: string, text: string): Promise<void> {
  const file = join(root, ...path.split('/'))
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, text, 'utf8')
}

async function commit(root: string, message: string): Promise<string> {
  git(root, 'add', '-A')
  git(root, 'commit', '-m', message)
  return git(root, 'rev-parse', 'HEAD')
}

const MAIN_SPEC = `# workflows Specification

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

const EXPECTED = `# workflows Specification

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

const IDENTITY = { appLogin: 'dsh-agent[bot]', ownerLogin: 'owner', appAccountId: 4242 }
const REPOSITORY = 'owner/repo'
const GREEN_CHECKS = [{ name: 'ci', status: 'completed', conclusion: 'success' as const }]

function implementationEntry(overrides: Partial<MonitorEntry> = {}): MonitorEntry {
  return {
    pullRequest: {
      number: 5,
      headRefName: 'automation/impl/auth',
      headRefOid: 'a'.repeat(40),
      baseRefName: 'main',
      author: IDENTITY.appLogin,
      authorAccount: { login: IDENTITY.appLogin, id: IDENTITY.appAccountId, type: 'Bot' },
      headRepositoryOwner: 'owner',
      headRepository: 'owner/repo',
      baseRepository: 'owner/repo',
      mergeable: 'MERGEABLE',
      body: 'Refs #7\n',
    },
    reviews: [],
    comments: [],
    checks: GREEN_CHECKS,
    receipt: 'match',
    integration: true,
    integrationStatus: {
      readiness: { ready: true, state: 'ready', detail: '', remedy: '' },
      state: 'ready',
    },
    ...overrides,
  }
}

function monitorPlan(entry: MonitorEntry, now = Date.parse('2026-01-01T12:00:00.000Z')) {
  return planMonitor({
    entries: [entry],
    identity: IDENTITY,
    repository: REPOSITORY,
    now,
  })[0]
}

describe('clean archive, base update, and unarchive acceptance', () => {
  it('preserves the integration PASS through the full clean chain, requires fresh owner approval, and renews review after an edit', async () => {
    const root = await mkdtemp(join(tmpdir(), 'backlog-archive-chain-'))
    roots.push(root)
    git(root, 'init', '-b', 'main')
    git(root, 'config', 'user.email', 'test@example.com')
    git(root, 'config', 'user.name', 'Test')
    await write(root, '.gitignore', '.dsh/\n')
    await write(root, 'openspec/specs/workflows/spec.md', MAIN_SPEC)
    await write(
      root,
      'openspec/changes/auth/tasks.md',
      '# Tasks\n\n## 1. Lane (lane 1, owns `src/**`)\n\n- [x] 1.1 Add the engine\n',
    )
    const taskId = taskIdOf('Add the engine')
    await write(
      root,
      `openspec/changes/auth/reviews/${taskId}.json`,
      JSON.stringify({
        rule: 'task-review',
        change: 'auth',
        scope: 'task',
        taskId,
        digest: 'a'.repeat(64),
        verdict: 'PASS',
        findings: [],
        target: { provider: 'spawn' },
        time: '2026-01-01T00:00:00.000Z',
      }),
    )
    await write(root, 'openspec/changes/auth/proposal.md', '# Proposal\n')
    await write(root, 'openspec/changes/auth/design.md', '# Design\n')
    await write(root, 'openspec/changes/auth/specs/workflows/spec.md', DELTA)
    await write(root, 'src/engine.ts', 'export const engine = 1\n')
    const reviewed = await commit(root, 'reviewed implementation H1')
    const specDigest = await currentSpecDigest(root, 'auth')
    if (specDigest === undefined) throw new Error('missing spec digest')
    await write(
      root,
      '.dsh/workflows/records/spec-review/auth/spec.json',
      JSON.stringify({
        rule: 'spec-review',
        change: 'auth',
        phase: 'spec',
        scope: 'whole',
        digest: specDigest,
        verdict: 'PASS',
        findings: [],
        target: { provider: 'spawn' },
        time: '2026-01-01T00:00:00.000Z',
      }),
    )
    const derived = await readExpectedConformance(join(root, 'openspec', 'changes', 'auth'))
    if (!derived.ok) throw new Error(derived.error)
    const conformance = derived.expected.ids.map((id) => ({
      id,
      status: 'met',
      evidence: 'src/engine.ts; vitest',
    }))
    const scopeDigest = await scopedCurrentWorktreeDigest(root, 'auth', specDigest, defaultGit)
    if (scopeDigest === undefined) throw new Error('missing scoped digest')
    await write(
      root,
      '.dsh/workflows/records/integration-review/auth/integration.json',
      JSON.stringify({
        rule: 'integration-review',
        change: 'auth',
        phase: 'integration',
        scope: 'whole',
        digest: scopeDigest,
        scopeDigest,
        workspace: root,
        reviewedWorktree: root,
        reviewedRevision: reviewed,
        reviewedHead: reviewed,
        verdict: 'PASS',
        findings: [],
        conformance,
        target: { provider: 'spawn' },
        time: '2026-01-01T00:00:00.000Z',
      }),
    )
    git(root, 'branch', 'work', reviewed)
    git(root, 'checkout', 'work')
    // APPEND TEST
    // H2: standard archive with the exact spec sync.
    await mkdir(join(root, 'openspec', 'changes', 'archive'), { recursive: true })
    git(root, 'mv', 'openspec/changes/auth', 'openspec/changes/archive/2026-01-01-auth')
    await write(root, 'openspec/specs/workflows/spec.md', EXPECTED)
    const archived = await commit(root, 'archive H2')
    expect(archived).not.toBe(reviewed)
    expect(
      await verifyIntegrationCoverage({
        workspace: root,
        change: 'auth',
        baseRef: 'main',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: true, cleanTransition: true })
    // H3: a clean automatic base update introduces no implementation edit.
    git(root, 'checkout', 'main')
    await write(root, 'base-1.txt', 'independent base advance\n')
    const baseHead = await commit(root, 'base advance')
    git(root, 'checkout', 'work')
    const updated = await runManagedBaseUpdate({
      workspace: root,
      change: 'auth',
      branch: 'work',
      base: 'main',
      runGit: defaultGit,
    })
    expect(updated).toMatchObject({ ok: true, transition: 'updated' })
    if (!updated.ok) throw new Error(updated.reason)
    const cleanBase = updated.head
    expect(cleanBase).not.toBe(archived)
    expect(
      await verifyIntegrationCoverage({
        workspace: root,
        change: 'auth',
        baseRef: 'main',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: true, cleanTransition: true })
    // H4: mandatory unarchive restores the active change with the original spec.
    git(root, 'mv', 'openspec/changes/archive/2026-01-01-auth', 'openspec/changes/auth')
    await write(root, 'openspec/specs/workflows/spec.md', MAIN_SPEC)
    const unarchived = await commit(root, 'unarchive H4')
    expect(unarchived).not.toBe(cleanBase)
    expect(
      await verifyIntegrationCoverage({
        workspace: root,
        change: 'auth',
        baseRef: 'main',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: true, cleanTransition: true })
    // Fresh owner approval is mandatory on H4; the old H1 approval cannot authorize it.
    const oldReview = {
      id: 5,
      login: 'owner',
      state: 'APPROVED',
      commitId: reviewed,
      submittedAt: '2026-01-01T01:00:00.000Z',
    }
    const oldPresentation = {
      headSha: reviewed,
      presentedAt: '2026-01-01T00:00:00.000Z',
      commentId: 1,
    }
    const oldApproval = {
      reviewId: 5,
      commitSha: reviewed,
      approvedAt: '2026-01-01T01:00:00.000Z',
    }
    const h4Presentation = {
      headSha: unarchived,
      presentedAt: '2026-01-01T02:00:00.000Z',
      commentId: 2,
    }
    const h4PullRequest = {
      ...implementationEntry().pullRequest,
      headRefOid: unarchived,
    }
    const moved = monitorPlan(
      implementationEntry({
        pullRequest: h4PullRequest,
        reviews: [oldReview],
        presentation: oldPresentation,
        approval: oldApproval,
        monitor: { processedReviews: [5] },
      }),
    )
    expect(moved?.action).toBe('present')
    expect(
      acceptedMonitorApproval({
        reviews: [oldReview],
        presentation: h4Presentation,
        ...IDENTITY,
      }),
    ).toBeUndefined()
    const waiting = monitorPlan(
      implementationEntry({
        pullRequest: h4PullRequest,
        reviews: [oldReview],
        presentation: h4Presentation,
        approval: oldApproval,
        monitor: { processedReviews: [5] },
      }),
    )
    expect(waiting?.action).toBe('wait')
    expect(waiting?.reasons.join(' ')).toContain('owner APPROVED')
    const freshReview = {
      id: 6,
      login: 'owner',
      state: 'APPROVED',
      commitId: unarchived,
      submittedAt: '2026-01-01T03:00:00.000Z',
    }
    const freshApproval = {
      reviewId: 6,
      commitSha: unarchived,
      approvedAt: '2026-01-01T03:00:00.000Z',
    }
    const freshPresented = { ...h4Presentation, presentedAt: '2026-01-01T02:30:00.000Z' }
    expect(
      acceptedMonitorApproval({
        reviews: [oldReview, freshReview],
        presentation: freshPresented,
        ...IDENTITY,
      }),
    ).toMatchObject({ id: 6 })
    const approved = monitorPlan(
      implementationEntry({
        pullRequest: h4PullRequest,
        reviews: [oldReview, freshReview],
        presentation: freshPresented,
        approval: freshApproval,
        monitor: { processedReviews: [5, 6] },
      }),
    )
    // With the preserved integration PASS the monitor requests the archive,
    // never another integration round.
    expect(approved?.action).toBe('archive')
    expect(approved?.action).not.toBe('review')
    // H5: archive-only successor under the fresh H4 approval; still no new round.
    await mkdir(join(root, 'openspec', 'changes', 'archive'), { recursive: true })
    git(root, 'mv', 'openspec/changes/auth', 'openspec/changes/archive/2026-01-02-auth')
    await write(root, 'openspec/specs/workflows/spec.md', EXPECTED)
    const rearchived = await commit(root, 'archive H5 under fresh approval')
    expect(rearchived).not.toBe(unarchived)
    expect(
      await verifyIntegrationCoverage({
        workspace: root,
        change: 'auth',
        baseRef: 'main',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: true, cleanTransition: true })
    expect(
      await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'main',
        runGit: defaultGit,
      }),
    ).toEqual({ ok: true })
    expect(
      JSON.parse(
        await readFile(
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
      ),
    ).toMatchObject({ reviewedHead: reviewed, digest: scopeDigest, verdict: 'PASS' })
    expect(baseHead).toBeTruthy()
    // An implementation edit after H5 invalidates the preserved PASS and
    // refuses merge authorization until a renewed integration review.
    await write(root, 'src/engine.ts', 'export const engine = 2\n')
    await commit(root, 'post-approval implementation edit')
    expect(
      await verifyIntegrationCoverage({
        workspace: root,
        change: 'auth',
        baseRef: 'main',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: false })
    expect(
      await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'main',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: false })
  }, 120_000)
})
