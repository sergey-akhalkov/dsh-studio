import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { decideArchiveAuthorization } from '../src/host/archive-authorization.ts'
import {
  type AutomationCheck,
  type AutomationPresentation,
  type AutomationReview,
  acceptedOwnerReview,
  checksAreGreen,
  issueAutomationReceipt,
  planDigestAtCommit,
  verifyAutomationReceipt,
} from '../src/host/automation-receipt.ts'
import { currentSpecDigest } from '../src/host/evidence.ts'
import { evaluateArchiveGate } from '../src/host/gates.ts'
import type { GitRunner } from '../src/host/git.ts'
import { HostAuth } from '../src/host/host-auth.ts'
import { issueAdoptionReceipt, readReceipt, receiptPath } from '../src/host/receipts.ts'
import { createRun, listAuthenticatedRuns, type WorkflowRun, writeRun } from '../src/host/runs.ts'

/**
 * The Host automation receipt: the owner's review at the presented head signs
 * the standard adoption receipt for the approved commit tree's plan digest; a
 * local PASS for another plan, a red check, or a bad signature writes nothing.
 * The archive gate compares the signed digest with the current PASS.
 */

const TEMP_DIRECTORIES: string[] = []
const HEAD = 'a'.repeat(40)
const PRESENTED_AT = '2026-01-01T00:00:00.000Z'
const LATER = '2026-01-01T00:10:00.000Z'
const DIGEST_A = 'a'.repeat(64)
const DIGEST_B = 'b'.repeat(64)

afterEach(async () => {
  await Promise.all(
    TEMP_DIRECTORIES.splice(0).map(async (directory) => {
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
    }),
  )
})

async function tempWorkspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-automation-receipt-'))
  TEMP_DIRECTORIES.push(directory)
  return directory
}

function auth(): HostAuth {
  return HostAuth.fromKey('test-automation-receipt-host-key-0123456789')
}

function presentation(headSha = HEAD): AutomationPresentation {
  return { headSha, presentedAt: PRESENTED_AT }
}

function review(overrides: Partial<AutomationReview> = {}): AutomationReview {
  return {
    id: 10,
    login: 'owner',
    state: 'APPROVED',
    commitId: HEAD,
    submittedAt: LATER,
    ...overrides,
  }
}

function ownerCheck(): AutomationCheck {
  return { name: 'ci', status: 'completed', conclusion: 'success' }
}

/** The plan files one standard change carries. */
const PLAN: Readonly<Record<string, string>> = {
  'proposal.md': '# Proposal\n',
  'design.md': '# Design\n',
  'tasks.md': '- [x] 1.1 Task\n',
  'specs/workflows/spec.md': '# Spec\n',
}

async function writeChange(
  workspace: string,
  files: Readonly<Record<string, string>> = PLAN,
): Promise<string> {
  for (const [name, text] of Object.entries(files)) {
    const file = join(workspace, 'openspec', 'changes', 'auth', name)
    await mkdir(join(file, '..'), { recursive: true })
    await writeFile(file, text, 'utf8')
  }
  const digest = (await currentSpecDigest(workspace, 'auth')) as string
  const record = join(workspace, '.dsh', 'workflows', 'records', 'spec-review', 'auth', 'spec.json')
  await mkdir(join(record, '..'), { recursive: true })
  await writeFile(
    record,
    `${JSON.stringify(
      {
        rule: 'spec-review',
        change: 'auth',
        phase: 'spec',
        scope: 'whole',
        verdict: 'PASS',
        digest,
        findings: [],
        time: PRESENTED_AT,
        target: { provider: 'codex-subagent' },
      },
      null,
      2,
    )}\n`,
    'utf8',
  )
  return digest
}

function blobOf(path: string, content: string): string {
  return createHash('sha256').update(`${path}\0${content}`).digest('hex').slice(0, 40)
}

/**
 * A git seam over one frozen tree: `ls-tree` returns the change blobs and
 * `cat-file` returns their content, exactly the shape the production read uses.
 */
function treeGit(
  files: Readonly<Record<string, string>> = PLAN,
  options: { readonly unreadable?: boolean } = {},
): GitRunner {
  const entries = Object.entries(files).map(([name, content]) => ({
    path: `openspec/changes/auth/${name}`,
    content,
    blob: blobOf(name, content),
  }))
  return async (args) => {
    if (options.unreadable === true) throw new Error('git: unreadable')
    if (args[0] === 'ls-tree') {
      return Buffer.from(
        `${entries.map((entry) => `100644 blob ${entry.blob}\t${entry.path}`).join('\0')}\0`,
        'utf8',
      )
    }
    if (args[0] === 'cat-file') {
      const found = entries.find((entry) => entry.blob === args[2])
      if (found === undefined) throw new Error('git: missing blob')
      return Buffer.from(found.content, 'utf8')
    }
    throw new Error(`git: unexpected ${args[0] ?? 'command'}`)
  }
}

/** The validation seam: records the calls and returns the requested verdict. */
function validateStub(ok = true): {
  readonly calls: string[]
  readonly validate: (
    workspace: string,
    change: string,
  ) => Promise<{
    readonly ok: boolean
    readonly detail: string
  }>
} {
  const calls: string[] = []
  return {
    calls,
    validate: (workspace, change) => {
      calls.push(`${workspace}\0${change}`)
      return Promise.resolve(ok ? { ok: true, detail: '' } : { ok: false, detail: 'bad spec' })
    },
  }
}

async function issue(
  workspace: string,
  overrides: {
    readonly files?: Readonly<Record<string, string>>
    readonly reviews?: readonly AutomationReview[]
    readonly checks?: readonly AutomationCheck[]
    readonly git?: GitRunner
    readonly validateOk?: boolean
  } = {},
) {
  const stub = validateStub(overrides.validateOk ?? true)
  const result = await issueAutomationReceipt({
    workspace,
    change: 'auth',
    presentation: presentation(),
    reviews: overrides.reviews ?? [review()],
    checks: overrides.checks ?? [ownerCheck()],
    ownerLogin: 'owner',
    appLogin: 'dsh-agent[bot]',
    auth: auth(),
    runGit: overrides.git ?? treeGit(overrides.files),
    validate: stub.validate,
  })
  return { result, validateCalls: stub.calls }
}

async function receiptsState(workspace: string): Promise<Record<string, string>> {
  const directory = join(workspace, '.dsh', 'workflows', 'receipts')
  const names = await readdir(directory).catch(() => [] as string[])
  const state: Record<string, string> = {}
  for (const name of names.sort()) {
    state[name] = await readFile(join(directory, name), 'utf8')
  }
  return state
}

describe('automation receipt issuance', () => {
  it('signs the standard adoption receipt for the owner review at the approved tree', async () => {
    const workspace = await tempWorkspace()
    const digest = await writeChange(workspace)
    const { result, validateCalls } = await issue(workspace)
    expect(result).toEqual({ ok: true, digest, kind: 'adoption' })
    expect(validateCalls).toHaveLength(1)
    expect(await readReceipt(workspace, 'auth', auth())).toMatchObject({
      kind: 'adoption',
      change: 'auth',
      digest,
    })
  })

  it("writes nothing for the app's own review or a foreign approval", async () => {
    const workspace = await tempWorkspace()
    await writeChange(workspace)
    for (const reviews of [
      [review({ login: 'dsh-agent[bot]' })],
      [review({ login: 'someone-else' })],
    ]) {
      const { result } = await issue(workspace, { reviews })
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.reason).toContain('APPROVED review')
      await expect(readFile(receiptPath(workspace, 'auth'), 'utf8')).rejects.toMatchObject({
        code: 'ENOENT',
      })
    }
  })

  it('ignores an approval submitted before the presentation or for another head', async () => {
    const workspace = await tempWorkspace()
    await writeChange(workspace)
    const before = await issue(workspace, {
      reviews: [review({ submittedAt: '2025-12-31T23:59:00.000Z' })],
    })
    expect(before.result.ok).toBe(false)
    const otherHead = await issue(workspace, {
      reviews: [review({ commitId: 'b'.repeat(40) })],
    })
    expect(otherHead.result.ok).toBe(false)
    expect(await receiptsState(workspace)).toEqual({})
  })

  it('refuses a revoked approval (later changes-requested or dismissed) and signs nothing', async () => {
    const workspace = await tempWorkspace()
    await writeChange(workspace)
    for (const state of ['CHANGES_REQUESTED', 'DISMISSED']) {
      const { result } = await issue(workspace, {
        reviews: [review(), review({ id: 11, state, submittedAt: '2026-01-01T00:20:00.000Z' })],
      })
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.reason).toContain('APPROVED review')
    }
    expect(await receiptsState(workspace)).toEqual({})
  })

  it('issues the first H1 adoption for a revised plan B only at its own tree and PASS digest', async () => {
    const workspace = await tempWorkspace()
    const digestA = await writeChange(workspace)
    const first = await issue(workspace)
    expect(first.result).toEqual({ ok: true, digest: digestA, kind: 'adoption' })
    const planB = { ...PLAN, 'proposal.md': '# Proposal B revised\n' }
    const digestB = await writeChange(workspace, planB)
    expect(digestB).not.toBe(digestA)
    // The new approved H1 tree and its fresh owner review sign plan B; the
    // old plan A tree cannot piggyback on plan B's local PASS.
    const stale = await issue(workspace, { files: PLAN })
    expect(stale.result.ok).toBe(false)
    if (!stale.result.ok) expect(stale.result.reason).toContain('different plan')
    const revised = await issue(workspace, { files: planB })
    expect(revised.result).toEqual({ ok: true, digest: digestB, kind: 'adoption' })
    expect(await readReceipt(workspace, 'auth', auth())).toMatchObject({
      digest: digestB,
      kind: 'adoption',
    })
  })

  it('signs nothing when the local PASS is for another approved tree', async () => {
    const workspace = await tempWorkspace()
    const passDigest = await writeChange(workspace)
    // The approved commit tree carries plan B; the local PASS is plan A.
    const otherPlan = { ...PLAN, 'proposal.md': '# Proposal B\n' }
    const { result } = await issue(workspace, { files: otherPlan })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toContain('different plan')
    expect(await receiptsState(workspace)).toEqual({})
    // The local PASS digest is untouched by the attempt.
    expect(await currentSpecDigest(workspace, 'auth')).toBe(passDigest)
  })

  it('signs nothing when a check is red or still running', async () => {
    const workspace = await tempWorkspace()
    await writeChange(workspace)
    for (const checks of [
      [{ name: 'ci', status: 'completed', conclusion: 'failure' }],
      [{ name: 'ci', status: 'in_progress', conclusion: null }],
    ]) {
      const { result } = await issue(workspace, { checks })
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.reason).toContain('checks are not green')
    }
    expect(await receiptsState(workspace)).toEqual({})
  })

  it('signs nothing before any check result arrives, then signs the green set', async () => {
    const workspace = await tempWorkspace()
    const digest = await writeChange(workspace)
    // The API reports an empty check-run set: nothing has run yet, so the
    // approval is not yet mergeable and no receipt may be signed.
    const empty = await issue(workspace, { checks: [] })
    expect(empty.result.ok).toBe(false)
    if (!empty.result.ok) expect(empty.result.reason).toContain('no pull-request check result')
    expect(await receiptsState(workspace)).toEqual({})
    // The CI arrives green: the same approval now signs the current plan.
    const later = await issue(workspace)
    expect(later.result).toEqual({ ok: true, digest, kind: 'adoption' })
  })

  it('signs nothing when strict validation fails or the tree is unreadable', async () => {
    const workspace = await tempWorkspace()
    await writeChange(workspace)
    const invalid = await issue(workspace, { validateOk: false })
    expect(invalid.result.ok).toBe(false)
    if (!invalid.result.ok) expect(invalid.result.reason).toContain('validate')
    const unreadable = await issue(workspace, { git: treeGit(PLAN, { unreadable: true }) })
    expect(unreadable.result.ok).toBe(false)
    expect(await receiptsState(workspace)).toEqual({})
  })
})

describe('read-only receipt verification', () => {
  it('authorizes a valid receipt at the commit tree and writes nothing', async () => {
    const workspace = await tempWorkspace()
    const digest = await writeChange(workspace)
    await issueAdoptionReceipt(workspace, 'auth', digest, auth(), 1_000)
    const before = await receiptsState(workspace)
    const verified = await verifyAutomationReceipt({
      workspace,
      change: 'auth',
      auth: auth(),
      commit: HEAD,
      runGit: treeGit(),
    })
    expect(verified).toEqual({ ok: true, digest, kind: 'adoption' })
    expect(await receiptsState(workspace)).toEqual(before)
  })

  it('refuses a bad signature with a matching digest and writes nothing', async () => {
    const workspace = await tempWorkspace()
    const digest = await writeChange(workspace)
    const directory = join(workspace, '.dsh', 'workflows', 'receipts')
    await mkdir(directory, { recursive: true })
    const forged = `${JSON.stringify({
      v: 1,
      kind: 'adoption',
      change: 'auth',
      digest,
      issuedAt: 1,
      workspaceKey: workspace,
      signature: 'f'.repeat(64),
    })}\n`
    await writeFile(receiptPath(workspace, 'auth'), forged, 'utf8')
    const before = await receiptsState(workspace)
    const verified = await verifyAutomationReceipt({
      workspace,
      change: 'auth',
      auth: auth(),
      digest,
      runGit: treeGit(),
    })
    expect(verified.ok).toBe(false)
    if (!verified.ok) expect(verified.reason).toContain('no valid host-signed receipt')
    expect(await receiptsState(workspace)).toEqual(before)
  })

  it('refuses a receipt whose plan is not on the commit tree or the current PASS', async () => {
    const workspace = await tempWorkspace()
    await writeChange(workspace)
    await issueAdoptionReceipt(workspace, 'auth', DIGEST_A, auth(), 1_000)
    const otherTree = await verifyAutomationReceipt({
      workspace,
      change: 'auth',
      auth: auth(),
      commit: HEAD,
      runGit: treeGit(),
    })
    expect(otherTree.ok).toBe(false)
    if (!otherTree.ok) expect(otherTree.reason).toContain('commit tree')
    // One receipt signs one plan; a later PASS for another plan reuses nothing.
    const currentDigest = (await currentSpecDigest(workspace, 'auth')) as string
    await issueAdoptionReceipt(workspace, 'auth', currentDigest, auth(), 2_000)
    const verified = await verifyAutomationReceipt({
      workspace,
      change: 'auth',
      auth: auth(),
      digest: DIGEST_B,
      runGit: treeGit(),
    })
    expect(verified.ok).toBe(false)
  })

  it('refuses a whole-spec PASS record with missing required fields or an incompatible verdict', async () => {
    const workspace = await tempWorkspace()
    const digest = await writeChange(workspace)
    await issueAdoptionReceipt(workspace, 'auth', digest, auth(), 1_000)
    const record = join(
      workspace,
      '.dsh',
      'workflows',
      'records',
      'spec-review',
      'auth',
      'spec.json',
    )
    const original = JSON.parse(await readFile(record, 'utf8')) as Record<string, unknown>
    const invalid: readonly Record<string, unknown>[] = [
      (() => {
        const { findings: _findings, ...rest } = original
        return rest
      })(),
      (() => {
        const { target: _target, ...rest } = original
        return rest
      })(),
      {
        ...original,
        findings: [{ severity: 'P0', class: 'stale-input', title: 't', evidence: 'e', fix: 'f' }],
      },
    ]
    for (const value of invalid) {
      await writeFile(record, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
      const verified = await verifyAutomationReceipt({
        workspace,
        change: 'auth',
        auth: auth(),
        commit: HEAD,
        runGit: treeGit(),
      })
      expect(verified.ok).toBe(false)
    }
  })

  it('refuses verification when no commit is supplied', async () => {
    const workspace = await tempWorkspace()
    const digest = await writeChange(workspace)
    await issueAdoptionReceipt(workspace, 'auth', digest, auth(), 1_000)
    const verified = await verifyAutomationReceipt({
      workspace,
      change: 'auth',
      auth: auth(),
      runGit: treeGit(),
    })
    expect(verified.ok).toBe(false)
  })
})

describe('archive gate receipt digest comparison', () => {
  const receiptA = {
    v: 1 as const,
    kind: 'adoption' as const,
    change: 'auth',
    digest: DIGEST_A,
    issuedAt: 1,
    workspaceKey: '/workspace',
    signature: 's',
  }
  const receiptB = { ...receiptA, digest: DIGEST_B }
  function specRecord(digest: string): {
    ok: true
    evidence: { kind: 'record'; path: string; digest: string }
  } {
    return {
      ok: true,
      evidence: {
        kind: 'record',
        path: '.dsh/workflows/records/spec-review/auth/spec.json',
        digest,
      },
    }
  }

  it('allows the A/A pair and refuses the A/B pair with the same green evidence', () => {
    const evidence = {
      change: 'auth',
      runs: [],
      specRecord: specRecord(DIGEST_A),
      specEligibility: { ok: true as const, evidence: { kind: 'all' as const } },
      taskReview: { ok: true },
      integrationReview: { ok: true },
    }
    const matching = evaluateArchiveGate({ ...evidence, receipts: [receiptA] })
    expect(matching.kind).toBe('allow')
    const mismatched = evaluateArchiveGate({ ...evidence, receipts: [receiptB] })
    expect(mismatched.kind).toBe('deny')
    if (mismatched.kind === 'deny') {
      expect(mismatched.reason).toContain('plan digest')
      expect(mismatched.reason).toContain('another plan')
    }
  })
})

describe('archive gate refusal with an open required step', () => {
  it('refuses the archive and leaves the branch, change, and integration record unchanged', async () => {
    const workspace = await tempWorkspace()
    const digest = await writeChange(workspace)
    const integrationDirectory = join(
      workspace,
      '.dsh',
      'workflows',
      'records',
      'integration-review',
      'auth',
    )
    await mkdir(integrationDirectory, { recursive: true })
    const integrationFile = join(integrationDirectory, 'integration.json')
    await writeFile(
      integrationFile,
      `${JSON.stringify({
        rule: 'integration-review',
        change: 'auth',
        phase: 'integration',
        scope: 'whole',
        workspace,
        verdict: 'PASS',
        digest,
        findings: [],
        time: PRESENTED_AT,
      })}\n`,
      'utf8',
    )
    await issueAdoptionReceipt(workspace, 'auth', digest, auth(), 1_000)
    const run: WorkflowRun = createRun({
      definition: 'change-intake',
      trigger: 'tool.pre-execute',
      session: 'session-1',
      workspace,
      context: { name: 'auth' },
      steps: ['requirements', 'create-change', 'spec', 'approval'],
      now: 1_000,
    })
    await writeRun(workspace, run, auth())
    const planBefore = await readFile(
      join(workspace, 'openspec', 'changes', 'auth', 'tasks.md'),
      'utf8',
    )
    const integrationBefore = await readFile(integrationFile, 'utf8')
    const decision = await decideArchiveAuthorization(workspace, 'auth', {
      auth: auth(),
      definitions: [],
    })
    expect(decision.kind).toBe('deny')
    if (decision.kind === 'deny') {
      expect(decision.reason).toContain(run.id)
      expect(decision.reason).toContain('requirements')
    }
    expect(await readFile(join(workspace, 'openspec', 'changes', 'auth', 'tasks.md'), 'utf8')).toBe(
      planBefore,
    )
    expect(await readFile(integrationFile, 'utf8')).toBe(integrationBefore)
    await expect(
      readFile(join(workspace, 'openspec', 'changes', 'auth', 'archive'), 'utf8'),
    ).rejects.toMatchObject({ code: 'ENOENT' })
    // The signed receipt is still readable, and reads are the only side effect.
    expect(await readReceipt(workspace, 'auth', auth())).toMatchObject({ digest })
    expect(await listAuthenticatedRuns(workspace, auth())).toHaveLength(1)
  })
})

describe('owner review filter and checks', () => {
  it('accepts only the owner approval at the presented head after the presentation', () => {
    const base = {
      presentation: presentation(),
      ownerLogin: 'owner',
      appLogin: 'dsh-agent[bot]',
    }
    expect(acceptedOwnerReview({ ...base, reviews: [review()] })).toMatchObject({ id: 10 })
    expect(
      acceptedOwnerReview({ ...base, reviews: [review({ login: 'dsh-agent[bot]' })] }),
    ).toBeUndefined()
    expect(
      acceptedOwnerReview({
        ...base,
        reviews: [review({ submittedAt: '2025-12-31T23:59:00.000Z' })],
      }),
    ).toBeUndefined()
    // The latest accepted review wins while the older one stays ignored.
    const older = review({ id: 1, submittedAt: LATER })
    const newer = review({ id: 2, submittedAt: '2026-01-01T00:20:00.000Z' })
    expect(acceptedOwnerReview({ ...base, reviews: [older, newer] })).toMatchObject({ id: 2 })
    // A string id from the GitHub CLI orders by submission time like any other.
    const stringId = review({ id: 'PRR_example', submittedAt: '2026-01-01T00:30:00.000Z' })
    expect(acceptedOwnerReview({ ...base, reviews: [older, newer, stringId] })).toMatchObject({
      id: 'PRR_example',
    })
  })

  it('treats a completed green set as green, and no result as waiting', () => {
    expect(checksAreGreen([])).toBe(false)
    expect(checksAreGreen([ownerCheck()])).toBe(true)
    expect(checksAreGreen([{ name: 'ci', status: 'completed', conclusion: 'skipped' }])).toBe(true)
    expect(checksAreGreen([{ name: 'ci', status: 'queued', conclusion: null }])).toBe(false)
  })
})

describe('plan digest of a commit tree', () => {
  it('matches the working-copy digest and keeps the skip_specs marker bound', async () => {
    const workspace = await tempWorkspace()
    const digest = await writeChange(workspace)
    expect(
      await planDigestAtCommit({
        workspace,
        change: 'auth',
        commit: HEAD,
        runGit: treeGit(),
      }),
    ).toBe(digest)
    const markerFiles = {
      ...PLAN,
      '.openspec.yaml': 'schema: spec-driven\nskip_specs: true\n',
    }
    const marked = await planDigestAtCommit({
      workspace,
      change: 'auth',
      commit: HEAD,
      runGit: treeGit(markerFiles),
    })
    expect(marked).not.toBe(digest)
    expect(
      await planDigestAtCommit({
        workspace,
        change: 'auth',
        commit: 'not-a-commit',
        runGit: treeGit(),
      }),
    ).toBeUndefined()
  })
})
