import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  authorizeUserArchive,
  decideArchiveAuthorization,
} from '../src/host/archive-authorization.ts'
import { currentSpecDigest, reviewDigest } from '../src/host/evidence.ts'
import { evaluateArchiveGate } from '../src/host/gates.ts'
import { defaultGit } from '../src/host/git.ts'
import { HostAuth } from '../src/host/host-auth.ts'
import { runManagedBaseUpdate } from '../src/host/merge-authorization.ts'
import type { WorkflowReceipt } from '../src/host/receipts.ts'
import { issueAdoptionReceipt } from '../src/host/receipts.ts'
import { FINDINGS_REPAIR_GUIDANCE } from '../src/host/review-guidance.ts'
import { reviewInputTree } from '../src/host/review-snapshot.ts'

/**
 * The required integration review on the archive path: the agent command is
 * refused while its current PASS is missing or stale, and the user-clicked
 * archive stays the explicit human override.
 */

const TEMP_DIRECTORIES: string[] = []
const DIGEST = 'a'.repeat(64)

async function tempWorkspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-archive-auth-'))
  TEMP_DIRECTORIES.push(directory)
  return directory
}

afterEach(async () => {
  await Promise.all(
    TEMP_DIRECTORIES.splice(0).map(async (directory) => {
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
    }),
  )
})

async function writeArtifact(workspace: string, path: string, text = 'artifact\n'): Promise<void> {
  const file = join(workspace, path)
  await mkdir(join(file, '..'), { recursive: true })
  await writeFile(file, text, 'utf8')
}

async function writeJson(workspace: string, path: string, value: unknown): Promise<void> {
  await writeArtifact(workspace, path, `${JSON.stringify(value, null, 2)}\n`)
}

/** A change directory whose whole-spec PASS record is current. */
async function writableChange(workspace: string): Promise<string> {
  await writeArtifact(workspace, 'openspec/changes/auth/proposal.md', '# Proposal\n')
  await writeArtifact(workspace, 'openspec/changes/auth/design.md', '# Design\n')
  await writeArtifact(workspace, 'openspec/changes/auth/tasks.md', '- [x] 1.1 Task\n')
  await writeArtifact(workspace, 'openspec/changes/auth/specs/workflows/spec.md', '# Spec\n')
  const digest = (await currentSpecDigest(workspace, 'auth')) as string
  await writeJson(workspace, '.dsh/workflows/records/spec-review/auth/spec.json', {
    rule: 'spec-review',
    change: 'auth',
    phase: 'spec',
    scope: 'whole',
    verdict: 'PASS',
    digest,
    findings: [],
    time: '2026-01-01T00:00:00.000Z',
    target: { provider: 'codex-subagent', model: 'gpt-6-astra', reasoningEffort: 'xhigh' },
  })
  return digest
}

/** A spec-less change whose marker and whole-spec PASS record are current. */
async function specLessChange(workspace: string): Promise<string> {
  await writeArtifact(workspace, 'openspec/changes/auth/proposal.md', '# Proposal\n')
  await writeArtifact(workspace, 'openspec/changes/auth/design.md', '# Design\n')
  await writeArtifact(workspace, 'openspec/changes/auth/tasks.md', '- [x] 1.1 Task\n')
  await writeArtifact(
    workspace,
    'openspec/changes/auth/.openspec.yaml',
    'schema: spec-driven\nskip_specs: true\n',
  )
  const digest = (await currentSpecDigest(workspace, 'auth')) as string
  await writeJson(workspace, '.dsh/workflows/records/spec-review/auth/spec.json', {
    rule: 'spec-review',
    change: 'auth',
    phase: 'spec',
    scope: 'whole',
    verdict: 'PASS',
    digest,
    findings: [],
    time: '2026-01-01T00:00:00.000Z',
    target: { provider: 'codex-subagent', model: 'gpt-6-astra', reasoningEffort: 'xhigh' },
  })
  return digest
}

function intakeReceipt(): WorkflowReceipt {
  return {
    v: 1,
    kind: 'intake',
    change: 'auth',
    digest: DIGEST,
    issuedAt: 1,
    workspaceKey: '/workspace',
    signature: 'test',
  }
}

function currentSpec(): {
  ok: true
  evidence: { kind: 'record'; path: string; digest: string }
} {
  return {
    ok: true,
    evidence: {
      kind: 'record',
      path: '.dsh/workflows/records/spec-review/auth/spec.json',
      digest: DIGEST,
    },
  }
}

describe('integration review archive requirement', () => {
  it('refuses a missing or stale integration PASS and allows a current one', () => {
    const base = {
      change: 'auth',
      runs: [],
      receipts: [intakeReceipt()],
      specRecord: currentSpec(),
    }
    const missing = evaluateArchiveGate({
      ...base,
      integrationReview: {
        ok: false,
        text: 'the task list is complete and the current integration-review PASS is missing',
      },
    })
    expect(missing.kind).toBe('deny')
    if (missing.kind === 'deny') expect(missing.reason).toContain('integration-review')
    const stale = evaluateArchiveGate({
      ...base,
      integrationReview: {
        ok: false,
        text: 'the task list is complete and the current integration-review PASS is stale',
      },
    })
    expect(stale.kind).toBe('deny')
    if (stale.kind === 'deny') expect(stale.reason).toContain('stale')
    const current = evaluateArchiveGate({ ...base, integrationReview: { ok: true } })
    expect(current.kind).toBe('allow')
    // An incomplete task list omits the requirement entirely.
    const incomplete = evaluateArchiveGate({ ...base })
    expect(incomplete.kind).toBe('allow')
  })
})

describe('spec-less archive eligibility', () => {
  it('denies a click through the archive gate for a change with neither spec nor marker', async () => {
    const workspace = await tempWorkspace()
    await writeArtifact(workspace, 'openspec/changes/auth/proposal.md', '# Proposal\n')
    await writeArtifact(workspace, 'openspec/changes/auth/design.md', '# Design\n')
    await writeArtifact(workspace, 'openspec/changes/auth/tasks.md', '- [x] 1.1 Task\n')
    const digest = (await currentSpecDigest(workspace, 'auth')) as string
    await writeJson(workspace, '.dsh/workflows/records/spec-review/auth/spec.json', {
      rule: 'spec-review',
      change: 'auth',
      phase: 'spec',
      scope: 'whole',
      verdict: 'PASS',
      digest,
      findings: [],
      time: '2026-01-01T00:00:00.000Z',
      target: { provider: 'codex-subagent' },
    })
    const { verifySpecEligibility } = await import('../src/host/adoption.ts')
    const eligibility = await verifySpecEligibility(workspace, 'auth')
    expect(eligibility).toMatchObject({ ok: false })

    const decision = evaluateArchiveGate({
      change: 'auth',
      runs: [],
      receipts: [intakeReceipt()],
      specRecord: currentSpec(),
      specEligibility: eligibility,
    })
    expect(decision.kind).toBe('deny')
    if (decision.kind === 'deny') {
      expect(decision.reason).toContain('specs/**/spec.md')
      expect(decision.reason).toContain('skip_specs: true')
    }
  })

  it('authorizes a spec-less click and refuses it after the marker is removed', async () => {
    const workspace = await tempWorkspace()
    await specLessChange(workspace)
    const auth = HostAuth.fromKey('test-archive-host-key-0123456789')
    expect(await authorizeUserArchive(workspace, 'auth', auth)).toEqual({ ok: true })

    const removed = await tempWorkspace()
    await specLessChange(removed)
    await rm(join(removed, 'openspec', 'changes', 'auth', '.openspec.yaml'))
    const refused = await authorizeUserArchive(removed, 'auth', auth)
    expect(refused.ok).toBe(false)
    if (!refused.ok) expect(refused.reason).toContain('skip_specs: true')
  })
})

describe('pending exceptional publication archive boundary', () => {
  it('denies the archive gate while rollback data is pending or unreadable', async () => {
    const workspace = await tempWorkspace()
    await writableChange(workspace)
    await writeJson(workspace, '.dsh/workflows/pending-publications.json', {
      v: 1,
      publications: [
        {
          change: 'auth',
          runId: 'run-1',
          paths: [{ path: 'openspec/changes/auth/reviews/0123456789abcdef.json' }],
        },
      ],
    })
    const pending = await decideArchiveAuthorization(workspace, 'auth', { definitions: [] })
    expect(pending.kind).toBe('deny')
    if (pending.kind === 'deny') expect(pending.reason).toContain('rollback')
    await writeArtifact(workspace, '.dsh/workflows/pending-publications.json', '{broken')
    const malformed = await decideArchiveAuthorization(workspace, 'auth', { definitions: [] })
    expect(malformed.kind).toBe('deny')
    if (malformed.kind === 'deny') expect(malformed.reason).toContain('unreadable')
  })
})

describe('user-clicked archive override', () => {
  it('authorizes the click while the integration PASS is missing', async () => {
    const workspace = await tempWorkspace()
    await writableChange(workspace)
    // No integration record exists at all; the click is the explicit override.
    const result = await authorizeUserArchive(
      workspace,
      'auth',
      HostAuth.fromKey('test-archive-host-key-0123456789'),
    )
    expect(result).toEqual({ ok: true })
  })

  it('authorizes the click while the integration record is stale', async () => {
    const workspace = await tempWorkspace()
    await writableChange(workspace)
    await writeJson(workspace, '.dsh/workflows/records/integration-review/auth/integration.json', {
      rule: 'integration-review',
      change: 'auth',
      phase: 'integration',
      scope: 'whole',
      workspace,
      verdict: 'PASS',
      digest: 'b'.repeat(64),
      worktreeDigest: 'b'.repeat(64),
      findings: [],
      time: '2026-01-01T00:00:00.000Z',
      target: { provider: 'codex-subagent' },
    })
    const result = await authorizeUserArchive(
      workspace,
      'auth',
      HostAuth.fromKey('test-archive-host-key-0123456789'),
    )
    expect(result).toEqual({ ok: true })
  })
})

const CONFORMANCE_SPEC = [
  '## ADDED Requirements',
  '',
  '### Requirement: Alpha',
  'The system SHALL do alpha.',
  '',
  '#### Scenario: One',
  'Text.',
  '',
].join('\n')
const CONFORMANCE_ROWS = [
  {
    id: 'workflows::alpha',
    status: 'met',
    evidence: 'src/alpha.ts implements it; test/alpha.test.ts passes',
  },
  {
    id: 'workflows::alpha::one',
    status: 'met',
    evidence: 'src/alpha.ts covers it; test/alpha.test.ts passes',
  },
]

async function conformanceWorkspace(): Promise<{
  readonly workspace: string
  readonly changeDir: string
  readonly specDigest: string
  readonly integrationDigest: string
  readonly auth: HostAuth
}> {
  const workspace = await tempWorkspace()
  const changeDir = join(workspace, 'openspec', 'changes', 'auth')
  await mkdir(join(changeDir, 'specs', 'workflows'), { recursive: true })
  await mkdir(join(workspace, 'src'), { recursive: true })
  await writeFile(join(workspace, 'src', 'alpha.ts'), 'export const alpha = 1\n', 'utf8')
  await writeFile(join(workspace, '.gitignore'), '.dsh/\n', 'utf8')
  await writeFile(join(changeDir, 'proposal.md'), '# Proposal\n', 'utf8')
  await writeFile(join(changeDir, 'design.md'), '# Design\n', 'utf8')
  await writeFile(join(changeDir, 'tasks.md'), '# Tasks\n\n- [x] 1.1 Complete work\n', 'utf8')
  await writeFile(join(changeDir, 'specs', 'workflows', 'spec.md'), CONFORMANCE_SPEC, 'utf8')
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: workspace, stdio: 'ignore' })
  }
  git('init')
  git('config', 'user.name', 'archive-conformance-test')
  git('config', 'user.email', 'archive-conformance-test@example.test')
  git('add', '-A')
  git('commit', '-m', 'init')
  const specDigest = (await currentSpecDigest(workspace, 'auth')) as string
  await writeJson(workspace, '.dsh/workflows/records/spec-review/auth/spec.json', {
    rule: 'spec-review',
    change: 'auth',
    phase: 'spec',
    scope: 'whole',
    verdict: 'PASS',
    digest: specDigest,
    findings: [],
    time: '2026-01-01T00:00:00.000Z',
    target: { provider: 'codex-subagent' },
  })
  const auth = HostAuth.fromKey('test-archive-host-key-0123456789')
  await issueAdoptionReceipt(workspace, 'auth', specDigest, auth, 1_000)
  const tree = await reviewInputTree(
    workspace,
    { dir: changeDir },
    defaultGit,
    AbortSignal.timeout(10_000),
  )
  const integrationDigest = reviewDigest({ scope: 'whole', specDigest, tree })
  return { workspace, changeDir, specDigest, integrationDigest, auth }
}

async function writeIntegrationConformance(
  workspace: string,
  integrationDigest: string,
  overrides: Record<string, unknown> = {},
): Promise<void> {
  await writeJson(workspace, '.dsh/workflows/records/integration-review/auth/integration.json', {
    rule: 'integration-review',
    change: 'auth',
    phase: 'integration',
    scope: 'whole',
    workspace,
    verdict: 'PASS',
    digest: integrationDigest,
    findings: [],
    conformance: CONFORMANCE_ROWS,
    time: '2026-01-01T00:00:00.000Z',
    target: { provider: 'codex-subagent' },
    ...overrides,
  })
}

async function currentIntegrationDigest(
  workspace: string,
  changeDir: string,
  specDigest: string,
): Promise<string> {
  const tree = await reviewInputTree(
    workspace,
    { dir: changeDir },
    defaultGit,
    AbortSignal.timeout(10_000),
  )
  return reviewDigest({ scope: 'whole', specDigest, tree })
}

describe('agent archive conformance gate', () => {
  it('refuses without a marker and with archiveGate:false, and allows a complete current PASS', async () => {
    const { workspace, changeDir, specDigest, auth } = await conformanceWorkspace()
    const missing = await decideArchiveAuthorization(workspace, 'auth', {
      auth,
      definitions: [],
    })
    expect(missing.kind).toBe('deny')
    if (missing.kind === 'deny') {
      expect(missing.reason).toContain('integration-review')
      expect(missing.reason).toContain(
        'workflows(action: "start", definitionId: "integration-review"',
      )
    }
    await writeJson(workspace, 'openspec/review-approval.json', {
      version: 1,
      archiveGate: false,
    })
    const falseMarkerRefused = await decideArchiveAuthorization(workspace, 'auth', {
      auth,
      definitions: [],
    })
    expect(falseMarkerRefused.kind).toBe('deny')
    if (falseMarkerRefused.kind === 'deny') {
      expect(falseMarkerRefused.reason).toContain('integration-review')
    }
    const falseMarkerDigest = await currentIntegrationDigest(workspace, changeDir, specDigest)
    await writeIntegrationConformance(workspace, falseMarkerDigest)
    const withFalseMarker = await decideArchiveAuthorization(workspace, 'auth', {
      auth,
      definitions: [],
    })
    expect(
      withFalseMarker.kind,
      withFalseMarker.kind === 'deny' ? withFalseMarker.reason : '',
    ).toBe('allow')
    await rm(join(workspace, 'openspec', 'review-approval.json'))
    const noMarkerDigest = await currentIntegrationDigest(workspace, changeDir, specDigest)
    await writeIntegrationConformance(workspace, noMarkerDigest)
    const withoutMarker = await decideArchiveAuthorization(workspace, 'auth', {
      auth,
      definitions: [],
    })
    expect(withoutMarker.kind, withoutMarker.kind === 'deny' ? withoutMarker.reason : '').toBe(
      'allow',
    )
  })

  it('refuses old-schema, malformed, unknown-ID, and gap-carrying integration records', async () => {
    const { workspace, integrationDigest, auth } = await conformanceWorkspace()
    const decide = () => decideArchiveAuthorization(workspace, 'auth', { auth, definitions: [] })
    await writeIntegrationConformance(workspace, integrationDigest, {
      conformance: undefined,
    })
    const oldSchema = await decide()
    expect(oldSchema.kind).toBe('deny')
    if (oldSchema.kind === 'deny') {
      expect(oldSchema.reason).toContain('predates the conformance ledger')
      expect(oldSchema.reason).toContain(
        'workflows(action: "start", definitionId: "integration-review"',
      )
    }
    await writeIntegrationConformance(workspace, integrationDigest, {
      conformance: [{ id: 'workflows::alpha', status: 'met', evidence: 'partial' }],
    })
    const missingRow = await decide()
    expect(missingRow.kind).toBe('deny')
    if (missingRow.kind === 'deny') {
      expect(missingRow.reason).toContain('does not match the current expected IDs')
    }
    await writeIntegrationConformance(workspace, integrationDigest, {
      conformance: [{ id: 'workflows::alpha', status: 'met', evidence: '   ' }],
    })
    const malformed = await decide()
    expect(malformed.kind).toBe('deny')
    if (malformed.kind === 'deny') {
      expect(malformed.reason).toContain('invalid')
    }
    await writeIntegrationConformance(workspace, integrationDigest, {
      verdict: 'FINDINGS',
      findings: [
        {
          severity: 'P1',
          class: 'spec-conformance',
          title: 'Scenario gap',
          evidence: 'the scenario fails',
          fix: 'implement it',
          conformanceId: 'workflows::alpha::one',
        },
      ],
      conformance: [
        CONFORMANCE_ROWS[0],
        {
          id: 'workflows::alpha::one',
          status: 'gap',
          evidence: 'the scenario fails; probe reproduces it',
        },
      ],
    })
    const gapCarrying = await decide()
    expect(gapCarrying.kind).toBe('deny')
    if (gapCarrying.kind === 'deny') {
      expect(gapCarrying.reason).toContain('FINDINGS')
      expect(gapCarrying.reason).toContain('re-review only after the reviewed inputs')
      expect(gapCarrying.reason).not.toContain('definitionId: "integration-review"')
    }
  })

  it('refuses a stale all-met conformance PASS after the worktree changes', async () => {
    const { workspace, integrationDigest, auth } = await conformanceWorkspace()
    await writeIntegrationConformance(workspace, integrationDigest)
    expect(
      (await decideArchiveAuthorization(workspace, 'auth', { auth, definitions: [] })).kind,
    ).toBe('allow')
    await writeFile(join(workspace, 'src', 'alpha.ts'), 'export const alpha = 2\n', 'utf8')
    const stale = await decideArchiveAuthorization(workspace, 'auth', {
      auth,
      definitions: [],
    })
    expect(stale.kind).toBe('deny')
    if (stale.kind === 'deny') {
      expect(stale.reason).toContain('stale')
      expect(stale.reason).toContain(
        'workflows(action: "start", definitionId: "integration-review"',
      )
    }
  })

  it('keeps historical P1-only and mixed FINDINGS refused with the shared findings guidance', async () => {
    const { workspace, integrationDigest, auth } = await conformanceWorkspace()
    const decide = () => decideArchiveAuthorization(workspace, 'auth', { auth, definitions: [] })
    const ordinaryP1 = {
      severity: 'P1',
      class: 'missing-test',
      title: 'Missing test',
      evidence: 'no test covers the new branch',
      fix: 'add a focused test',
    }
    for (const conformance of [undefined, CONFORMANCE_ROWS]) {
      await writeIntegrationConformance(workspace, integrationDigest, {
        verdict: 'FINDINGS',
        findings: [ordinaryP1],
        conformance,
      })
      const historical = await decide()
      expect(historical.kind).toBe('deny')
      if (historical.kind === 'deny') {
        expect(historical.reason).toContain('FINDINGS')
        expect(historical.reason).toContain('only non-blocking P1 observations')
        expect(historical.reason).toContain('no blocking conformance gap')
        expect(historical.reason).toContain(FINDINGS_REPAIR_GUIDANCE)
        expect(historical.reason).not.toContain('unresolved conformance obligation')
        expect(historical.reason).not.toContain('repair the findings')
        expect(historical.reason).toContain('needs_repair')
        expect(historical.reason).toContain('no repair of non-blocking observations is demanded')
        expect(historical.reason).not.toContain('fresh integration review')
        expect(historical.reason).not.toContain('definitionId: "integration-review"')
      }
    }
    await writeIntegrationConformance(workspace, integrationDigest, {
      verdict: 'FINDINGS',
      findings: [
        {
          severity: 'P0',
          class: 'api-contract',
          title: 'Broken contract',
          evidence: 'the response shape contradicts the declared type',
          fix: 'restore the declared shape',
        },
        ordinaryP1,
      ],
      conformance: CONFORMANCE_ROWS,
    })
    const mixedP0 = await decide()
    expect(mixedP0.kind).toBe('deny')
    if (mixedP0.kind === 'deny') {
      expect(mixedP0.reason).toContain('FINDINGS')
      expect(mixedP0.reason).toContain('reproduced P0 blockers')
      expect(mixedP0.reason).toContain(FINDINGS_REPAIR_GUIDANCE)
      expect(mixedP0.reason).not.toContain('with only non-blocking P1 observations')
      expect(mixedP0.reason).toContain('re-review only after the reviewed inputs')
      expect(mixedP0.reason).not.toContain('definitionId: "integration-review"')
    }
    await writeIntegrationConformance(workspace, integrationDigest, {
      verdict: 'FINDINGS',
      findings: [
        {
          severity: 'P1',
          class: 'spec-conformance',
          title: 'Scenario gap',
          evidence: 'the scenario fails',
          fix: 'implement it',
          conformanceId: 'workflows::alpha::one',
        },
        ordinaryP1,
      ],
      conformance: [
        CONFORMANCE_ROWS[0],
        {
          id: 'workflows::alpha::one',
          status: 'gap',
          evidence: 'the scenario fails; probe reproduces it',
        },
      ],
    })
    const mixedGap = await decide()
    expect(mixedGap.kind).toBe('deny')
    if (mixedGap.kind === 'deny') {
      expect(mixedGap.reason).toContain('FINDINGS')
      expect(mixedGap.reason).toContain('blocking conformance gaps')
      expect(mixedGap.reason).toContain(FINDINGS_REPAIR_GUIDANCE)
      expect(mixedGap.reason).toContain('defer only non-blocking P1 observations')
      expect(mixedGap.reason).not.toContain('with only non-blocking P1 observations')
      expect(mixedGap.reason).toContain('re-review only after the reviewed inputs')
      expect(mixedGap.reason).not.toContain('definitionId: "integration-review"')
    }
  })

  it('keeps the user-click archive as the explicit override for incomplete conformance', async () => {
    const { workspace, integrationDigest, auth } = await conformanceWorkspace()
    await writeIntegrationConformance(workspace, integrationDigest, {
      verdict: 'FINDINGS',
      findings: [
        {
          severity: 'P1',
          class: 'spec-conformance',
          title: 'Scenario gap',
          evidence: 'the scenario fails',
          fix: 'implement it',
          conformanceId: 'workflows::alpha::one',
        },
      ],
      conformance: [
        CONFORMANCE_ROWS[0],
        {
          id: 'workflows::alpha::one',
          status: 'gap',
          evidence: 'the scenario fails; probe reproduces it',
        },
      ],
    })
    const agent = await decideArchiveAuthorization(workspace, 'auth', {
      auth,
      definitions: [],
    })
    expect(agent.kind).toBe('deny')
    expect(await authorizeUserArchive(workspace, 'auth', auth)).toEqual({ ok: true })
  })

  it('refuses the agent archive while a pending conflict review is outstanding', async () => {
    const { workspace, integrationDigest, auth } = await conformanceWorkspace()
    const head = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: workspace,
      encoding: 'utf8',
    }).trim()
    await writeIntegrationConformance(workspace, integrationDigest, { reviewedHead: head })
    const ready = await decideArchiveAuthorization(workspace, 'auth', { auth, definitions: [] })
    expect(ready.kind, ready.kind === 'deny' ? ready.reason : '').toBe('allow')
    // A differing base/branch pair recorded a conflict; the content digest still
    // matches the old all-met PASS, but that PASS covers no resolution.
    const conflict = { baseHead: 'c'.repeat(40), branchHead: head }
    await writeJson(workspace, '.dsh/workflows/records/integration-review/auth/merge.json', {
      version: 1,
      baseRef: 'main',
      baseHead: conflict.baseHead,
      branchHead: head,
      state: 'review-required',
      conflictAt: conflict,
    })
    const pending = await decideArchiveAuthorization(workspace, 'auth', { auth, definitions: [] })
    expect(pending.kind).toBe('deny')
    if (pending.kind === 'deny') {
      expect(pending.reason).toContain('integration-review')
      expect(pending.reason).toContain('recorded conflict resolution')
    }
    // The human click remains the explicit override.
    expect(await authorizeUserArchive(workspace, 'auth', auth)).toEqual({ ok: true })
  })
  it('keeps the archive PASS through a clean base update and refuses a later edit', async () => {
    const { workspace, changeDir, specDigest, auth } = await conformanceWorkspace()
    const git = (...args: string[]): void => {
      execFileSync('git', args, { cwd: workspace, stdio: 'ignore' })
    }
    const head = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: workspace,
      encoding: 'utf8',
    }).trim()
    const tree = await reviewInputTree(
      workspace,
      { dir: changeDir },
      defaultGit,
      AbortSignal.timeout(10_000),
    )
    const digest = reviewDigest({ scope: 'whole', specDigest, tree })
    await writeIntegrationConformance(workspace, digest, { reviewedHead: head })
    expect(
      (await decideArchiveAuthorization(workspace, 'auth', { auth, definitions: [] })).kind,
    ).toBe('allow')
    git('branch', 'work', head)
    git('branch', 'base', head)
    git('checkout', 'base')
    await writeFile(join(workspace, 'src', 'alpha.ts'), 'export const alpha = 2\n', 'utf8')
    execFileSync('git', ['add', '-A'], { cwd: workspace, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'base advances alpha'], {
      cwd: workspace,
      stdio: 'ignore',
    })
    git('checkout', 'work')
    const updated = await runManagedBaseUpdate({
      workspace,
      change: 'auth',
      branch: 'work',
      base: 'base',
      runGit: defaultGit,
    })
    expect(updated).toMatchObject({ ok: true, transition: 'updated' })
    const clean = await decideArchiveAuthorization(workspace, 'auth', {
      auth,
      definitions: [],
    })
    expect(clean.kind, clean.kind === 'deny' ? clean.reason : '').toBe('allow')
    await writeFile(join(workspace, 'src', 'alpha.ts'), 'export const alpha = 3\n', 'utf8')
    git('add', '-A')
    git('commit', '-m', 'independent edit')
    const edited = await decideArchiveAuthorization(workspace, 'auth', {
      auth,
      definitions: [],
    })
    expect(edited.kind).toBe('deny')
    if (edited.kind === 'deny') expect(edited.reason).toContain('stale')
  })
})
