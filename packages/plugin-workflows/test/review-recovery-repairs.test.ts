import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { acquireFileLock } from '../src/host/admission-lock.ts'
import { currentSpecDigest, verifyObligationUnfulfilled } from '../src/host/evidence.ts'
import { HostAuth } from '../src/host/host-auth.ts'
import { apply as applyHost } from '../src/host/index.ts'
import { localReviewRecordPath, writeLocalReviewRecord } from '../src/host/review.ts'
import { cyberPolicyError } from '../src/host/review-policy.ts'
import {
  createRun,
  listAuthenticatedRuns,
  readAuthenticatedRun,
  setRunStatus,
  type WorkflowRun,
  writeRun,
} from '../src/host/runs.ts'

const KEY = 'a'.repeat(64)
const SESSION = 'session-1'
const roots: string[] = []
const cleanups: Array<() => void> = []

const faults = vi.hoisted(() => ({
  runRenameCount: 0,
  failRunRenameAt: 0,
  tasksGate: undefined as
    | { readonly entered: () => void; readonly release: Promise<void> }
    | undefined,
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    readFile: (async (...args: Parameters<typeof actual.readFile>) => {
      const path = String(args[0]).replaceAll('\\', '/')
      const gate = faults.tasksGate
      if (gate !== undefined && path.endsWith('/openspec/changes/auth/tasks.md')) {
        gate.entered()
        await gate.release
      }
      return actual.readFile(...args)
    }) as typeof actual.readFile,
    rename: (async (...args: Parameters<typeof actual.rename>) => {
      const target = String(args[1]).replaceAll('\\', '/')
      if (target.includes('/.dsh/workflows/runs/') && target.endsWith('.json')) {
        faults.runRenameCount += 1
        if (
          faults.failRunRenameAt > 0 &&
          faults.runRenameCount === faults.failRunRenameAt
        ) {
          throw Object.assign(new Error('injected run write EIO'), { code: 'EIO' })
        }
      }
      return actual.rename(...args)
    }) as typeof actual.rename,
  }
})

beforeEach(() => {
  process.env.DSH_WORKFLOWS_HOST_KEY = KEY
  faults.runRenameCount = 0
  faults.failRunRenameAt = 0
  faults.tasksGate = undefined
})

afterEach(async () => {
  delete process.env.DSH_WORKFLOWS_HOST_KEY
  faults.tasksGate = undefined
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 }).catch(
      () => undefined,
    )
  }
})

function auth(): HostAuth {
  return HostAuth.fromKey(Buffer.from(KEY, 'hex'))
}

async function gitWorkspace(): Promise<string> {
  const workspace = await mkdtemp(join(tmpdir(), 'workflows-recovery-repairs-'))
  roots.push(workspace)
  await writeFile(join(workspace, '.gitignore'), '.dsh/\n', 'utf8')
  const changeDir = join(workspace, 'openspec', 'changes', 'auth')
  await mkdir(join(changeDir, 'specs', 'auth'), { recursive: true })
  await writeFile(join(changeDir, 'proposal.md'), '# Proposal\n', 'utf8')
  await writeFile(join(changeDir, 'design.md'), '# Design\n', 'utf8')
  await writeFile(join(changeDir, 'specs', 'auth', 'spec.md'), '# Spec\n', 'utf8')
  await writeFile(join(changeDir, 'tasks.md'), '# Tasks\n\n## 1. Engine\n\n- [x] 1.1 Only task\n', 'utf8')
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: workspace, stdio: 'ignore' })
  }
  git('init')
  git('config', 'user.name', 'repair-test')
  git('config', 'user.email', 'repair@example.test')
  git('add', '-A')
  git('commit', '-m', 'init')
  await mkdir(join(workspace, '.dsh', 'workflows', 'involvement'), { recursive: true })
  await writeFile(
    join(workspace, '.dsh', 'workflows', 'involvement', `${SESSION}.json`),
    JSON.stringify({ changes: ['auth'] }),
    'utf8',
  )
  return workspace
}

interface HostHarness {
  readonly ctx: Record<string, unknown>
  readonly agent: Record<string, unknown>
  readonly toolDefinitions: Array<Record<string, unknown>>
  readonly commands: Array<Record<string, unknown>>
  dispose(): void
  mutationReceipt(requestId: string): { status?: string; reason?: string; runId?: string } | undefined
}

function fakeHost(
  workspace: string,
  options: {
    readonly questions?: { ask(request: unknown): Promise<unknown> }
  } = {},
): HostHarness {
  const provided = new Map<string, unknown>()
  const toolDefinitions: Array<Record<string, unknown>> = []
  const commands: Array<Record<string, unknown>> = []
  const effectCleanups: Array<() => void> = []
  const agent = {
    id: SESSION,
    session: {
      id: SESSION,
      header: { origin: 'root' as const, cwd: workspace },
      snapshotEvents: () => [],
    },
    ctx: { on: () => () => {} },
    steer: () => {},
    inject: () => {},
    inbox: { remove: () => true },
  }
  const ctx = {
    get(name: string): unknown {
      if (name === 'agents') return { get: () => agent, list: () => [agent] }
      if (name === 'workingDirectory') return { get: () => workspace }
      if (name === 'fs') {
        return {
          resolve: async (path: string) => ({ targetKey: path }),
          watch: async () => async () => {},
        }
      }
      if (name === 'connection') return { fetch: { register: () => () => {} } }
      if (name === 'subagents') {
        return {
          getProvider: (provider: string) => (provider === 'codex-subagent' ? {} : undefined),
          startActivation: async () => ({
            childId: 'child-1',
            result: new Promise(() => undefined),
            dispose: async () => undefined,
          }),
        }
      }
      if (name === 'systemPrompt') return { context: () => () => {} }
      if (name === 'tools') {
        return {
          get: () => undefined,
          register: (definition: unknown) => {
            toolDefinitions.push(definition as Record<string, unknown>)
            return () => {}
          },
        }
      }
      if (name === 'commands') {
        return {
          register: (definition: unknown) => {
            commands.push(definition as Record<string, unknown>)
            return () => {}
          },
        }
      }
      if (name === 'userQuestions' && options.questions !== undefined) return options.questions
      if (provided.has(name)) return provided.get(name)
      return undefined
    },
    provide(name: string, value: unknown): void {
      provided.set(name, value)
    },
    on: () => () => {},
    effect(callback: () => () => void): () => void {
      const cleanup = callback()
      if (typeof cleanup === 'function') effectCleanups.push(cleanup)
      return () => {}
    },
  }
  const host: HostHarness = {
    ctx,
    agent,
    toolDefinitions,
    commands,
    dispose: () => {
      for (const cleanup of effectCleanups.splice(0).reverse()) {
        try {
          cleanup()
        } catch {
          // Test disposal is best effort.
        }
      }
    },
    mutationReceipt: (requestId: string) => {
      const service = provided.get('workflowsMutationReceipts') as
        | {
            receipt?: (
              scope: { readonly workspace: string; readonly session: string },
              requestId: string,
            ) => { status?: string; reason?: string; runId?: string } | undefined
          }
        | undefined
      return service?.receipt?.({ workspace, session: SESSION }, requestId)
    },
  }
  cleanups.push(() => host.dispose())
  return host
}

async function startWorkflows(
  host: HostHarness,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<{ status?: string; reason?: string; runId?: string }> {
  const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as
    | {
        execute: (
          input: Record<string, unknown>,
          context: { agent: unknown; signal?: AbortSignal },
        ) => Promise<{ text?: string }>
      }
    | undefined
  if (tool === undefined) throw new Error('the workflows tool was not registered')
  const result = await tool.execute(args, {
    agent: host.agent,
    signal: signal ?? new AbortController().signal,
  })
  const submitted = JSON.parse(result?.text ?? '') as {
    requestId?: string
    status?: string
  }
  if (submitted.requestId === undefined) return submitted
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const current = host.mutationReceipt(submitted.requestId)
    if (current !== undefined && current.status !== 'submitted') return current
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('the workflow start request did not settle')
}

async function runCommand(
  host: HostHarness,
  rawInput: string,
): Promise<{ kind?: string; text?: string }> {
  const command = host.commands.find((entry) => entry.name === 'workflows') as
    | { handler: (invocation: unknown) => Promise<{ kind?: string; text?: string }> }
    | undefined
  if (command === undefined) throw new Error('the workflows command was not registered')
  return await command.handler({
    agent: host.agent,
    commandId: 'cmd-policy',
    rawInput,
    attachments: [],
    signal: new AbortController().signal,
  })
}

function interruptedExplicitSpec(workspace: string): WorkflowRun {
  return setRunStatus(
    createRun({
      definition: { id: 'spec-review', name: 'Whole-spec review', version: 1 },
      trigger: 'turn.stopping',
      session: SESSION,
      workspace,
      context: { name: 'auth', explicitReview: true },
      steps: ['review'],
      now: 1_500,
      reviewKey: 'review:auth:whole:spec',
    }),
    'interrupted',
    2_500,
    'the host restarted',
  )
}

function publishingSpecRun(workspace: string): WorkflowRun {
  return createRun({
    definition: { id: 'spec-review', name: 'Whole-spec review', version: 1 },
    trigger: 'turn.stopping',
    session: SESSION,
    workspace,
    context: { name: 'auth' },
    steps: ['review'],
    now: 1_200,
    reviewKey: 'review:auth:whole:spec',
  })
}

async function writeSpecPolicyRefusal(workspace: string, runId: string): Promise<void> {
  const digest = await currentSpecDigest(workspace, 'auth')
  if (digest === undefined) throw new Error('the test change digest is unavailable')
  const written = await writeLocalReviewRecord(workspace, {
    definition: 'spec-review',
    rule: 'spec-review',
    change: 'auth',
    phase: 'spec',
    scope: 'whole',
    digest,
    verdict: 'ERROR',
    failureClass: 'permission',
    error: cyberPolicyError('Subagent failure (code: CYBER_POLICY)'),
    findings: [],
    target: { provider: 'codex-subagent' },
    reviewer: 'codex',
    runId,
    time: new Date().toISOString(),
  })
  expect(written.ok).toBe(true)
  expect(
    localReviewRecordPath({ definition: 'spec-review', change: 'auth', scope: 'whole', phase: 'spec' }),
  ).toContain('spec-review')
}

function yesToQuestions(): (request: unknown) => Promise<{ answers: unknown[] }> {
  return async (request) => {
    const questions =
      (request as { readonly questions?: ReadonlyArray<{ readonly id?: unknown }> }).questions ?? []
    return {
      answers: questions.map((question) => ({
        id: String(question.id ?? ''),
        selected: ['yes'],
      })),
    }
  }
}

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  label: string,
  timeoutMs = 20_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (await predicate()) return
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe('review admission and recovery repairs', () => {
  it('shares the strict verify applicability and satisfaction condition', () => {
    expect(verifyObligationUnfulfilled([], 100, undefined)).toBe(false)
    expect(verifyObligationUnfulfilled([], 100, 200)).toBe(false)
    expect(verifyObligationUnfulfilled(['pnpm check'], undefined, undefined)).toBe(false)
    expect(verifyObligationUnfulfilled(['pnpm check'], 100, undefined)).toBe(true)
    expect(verifyObligationUnfulfilled(['pnpm check'], 100, 100)).toBe(true)
    expect(verifyObligationUnfulfilled(['pnpm check'], 100, 101)).toBe(false)
  })

  it('does not consume an explicit request cancelled during the policy refusal check', async () => {
    const workspace = await gitWorkspace()
    const host = fakeHost(workspace)
    applyHost(host.ctx as never, {
      reviewers: { codex: { provider: 'codex-subagent' } },
    })
    try {
      const publisher = publishingSpecRun(workspace)
      await writeRun(workspace, publisher, auth())
      await writeSpecPolicyRefusal(workspace, publisher.id)
      const pending = interruptedExplicitSpec(workspace)
      await writeRun(workspace, pending, auth())
      let entered!: () => void
      const enteredPromise = new Promise<void>((resolve) => {
        entered = resolve
      })
      let release!: () => void
      const releasePromise = new Promise<void>((resolve) => {
        release = resolve
      })
      faults.tasksGate = { entered, release: releasePromise }
      const controller = new AbortController()
      const started = startWorkflows(
        host,
        { action: 'start', definitionId: 'spec-review', change: 'auth' },
        controller.signal,
      )
      // Wait until the read is genuinely suspended in the policy check.
      await enteredPromise
      controller.abort()
      release()
      await started.catch(() => ({ status: 'failed' }))
      faults.tasksGate = undefined
      const stored = await readAuthenticatedRun(workspace, pending.id, auth())
      expect(stored?.status).toBe('interrupted')
      expect(stored?.context.explicitReviewConsumed).not.toBe(true)
    } finally {
      faults.tasksGate = undefined
    }
  }, 120_000)

  it('prepares the confirmed retry policy outside workspace admission', async () => {
    const workspace = await gitWorkspace()
    let gateArmed = false
    let entered!: () => void
    const enteredPromise = new Promise<void>((resolve) => {
      entered = resolve
    })
    let release!: () => void
    const releasePromise = new Promise<void>((resolve) => {
      release = resolve
    })
    const host = fakeHost(workspace, {
      questions: {
        ask: async (request) => {
          gateArmed = true
          faults.tasksGate = { entered, release: releasePromise }
          return await yesToQuestions()(request)
        },
      },
    })
    applyHost(host.ctx as never, {
      reviewers: { codex: { provider: 'codex-subagent' } },
    })
    try {
      const publisher = publishingSpecRun(workspace)
      await writeRun(workspace, publisher, auth())
      await writeSpecPolicyRefusal(workspace, publisher.id)
      const command = runCommand(host, ` retry-policy ${publisher.id}`)
      await waitFor(() => gateArmed, 'retry-policy question answered')
      await enteredPromise
      // While the heavy refusal preparation is suspended, an independent
      // operation can take workspace admission.
      const releaseLock = await acquireFileLock(workspace, 'admission', {
        timeoutMs: 1_000,
        pollMs: 5,
      })
      await releaseLock()
      release()
      const result = await command
      expect(result.kind).toBe('success')
      expect(result.text).toContain('policy recovery')
    } finally {
      faults.tasksGate = undefined
    }
  }, 120_000)

  it('never returns started before the review reservation is persisted', async () => {
    const workspace = await gitWorkspace()
    const host = fakeHost(workspace)
    applyHost(host.ctx as never, {
      reviewers: { codex: { provider: 'codex-subagent' } },
    })
    try {
      faults.runRenameCount = 0
      faults.failRunRenameAt = 2
      const first = await startWorkflows(host, {
        action: 'start',
        definitionId: 'spec-review',
        change: 'auth',
      })
      expect(first.status).not.toBe('accepted')
      faults.failRunRenameAt = 0
      const runsAfterFailure = await listAuthenticatedRuns(workspace, auth())
      expect(
        runsAfterFailure.filter(
          (run) =>
            run.definition.id === 'spec-review' &&
            run.context.name === 'auth' &&
            (run.status === 'running' || run.status === 'blocked'),
        ),
      ).toHaveLength(0)
      const second = await startWorkflows(host, {
        action: 'start',
        definitionId: 'spec-review',
        change: 'auth',
      })
      expect(second.status).toBe('accepted')
      const runs = await listAuthenticatedRuns(workspace, auth())
      const active = runs.filter(
        (run) =>
          run.definition.id === 'spec-review' &&
          run.context.name === 'auth' &&
          (run.status === 'running' || run.status === 'blocked'),
      )
      expect(active).toHaveLength(1)
      const phases = active[0]?.steps.find((step) => step.id === 'review')?.phases
      expect(phases?.requestedAt).toBeDefined()
      expect(phases?.admittedAt).toBeDefined()
    } finally {
      faults.failRunRenameAt = 0
    }
  }, 120_000)
})
