import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { acquireFileLock } from '../src/host/admission-lock.ts'
import { buildConditionContext } from '../src/host/condition.ts'
import { currentSpecDigest, verifyObligationUnfulfilled } from '../src/host/evidence.ts'
import { HostAuth } from '../src/host/host-auth.ts'
import { apply as applyHost } from '../src/host/index.ts'
import { evaluateIntegrationReadiness } from '../src/host/integration-readiness.ts'
import { localReviewRecordPath, writeLocalReviewRecord } from '../src/host/review.ts'
import { cyberPolicyError } from '../src/host/review-policy.ts'
import {
  createRun,
  listAuthenticatedRuns,
  readAuthenticatedRun,
  setRunStatus,
  settleStep,
  stampReviewPhase,
  type WorkflowRun,
  writeRun,
} from '../src/host/runs.ts'
import { sectionRecordId, taskIdOf } from '../src/host/tasks.ts'

const KEY = 'a'.repeat(64)
const SESSION = 'session-1'
const roots: string[] = []
const cleanups: Array<() => void> = []

const faults = vi.hoisted(() => ({
  runRenameCount: 0,
  failRunRenameAt: 0,
  tasksGateSkip: 0,
  admissionHold: false,
  admissionAllow: 0,
  admissionAttempts: 0,
  tasksGate: undefined as
    | { readonly entered: () => void; readonly release: Promise<void> }
    | undefined,
  admissionGate: undefined as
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
        if (faults.tasksGateSkip > 0) {
          faults.tasksGateSkip -= 1
        } else {
          gate.entered()
          await gate.release
        }
      }
      return actual.readFile(...args)
    }) as typeof actual.readFile,
    rename: (async (...args: Parameters<typeof actual.rename>) => {
      const target = String(args[1]).replaceAll('\\', '/')
      if (target.includes('/.dsh/workflows/runs/') && target.endsWith('.json')) {
        faults.runRenameCount += 1
        if (faults.failRunRenameAt > 0 && faults.runRenameCount === faults.failRunRenameAt) {
          throw Object.assign(new Error('injected run write EIO'), { code: 'EIO' })
        }
      }
      const admissionGate = faults.admissionGate
      if (admissionGate !== undefined && target.endsWith('/locks/admission.lock')) {
        admissionGate.entered()
        await admissionGate.release
      }
      if (target.endsWith('/locks/admission.lock')) {
        faults.admissionAttempts += 1
        if (faults.admissionHold) {
          if (faults.admissionAllow > 0) faults.admissionAllow -= 1
          else throw Object.assign(new Error('lock already held'), { code: 'EEXIST' })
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
  faults.tasksGateSkip = 0
  faults.admissionHold = false
  faults.admissionAllow = 0
  faults.admissionAttempts = 0
  faults.tasksGate = undefined
  faults.admissionGate = undefined
})

afterEach(async () => {
  delete process.env.DSH_WORKFLOWS_HOST_KEY
  faults.tasksGate = undefined
  faults.admissionGate = undefined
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
  await writeFile(
    join(changeDir, 'tasks.md'),
    '# Tasks\n\n## 1. Engine\n\n- [x] 1.1 Only task\n',
    'utf8',
  )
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
  readonly steers: Array<Record<string, unknown>>
  emit(name: string, ...args: unknown[]): Promise<unknown>
  triggerFsChange(): void
  watcherCount(): number
  dispose(): void
  mutationReceipt(
    requestId: string,
  ): { status?: string; reason?: string; runId?: string } | undefined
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
  const listeners = new Map<string, Array<(...args: unknown[]) => unknown>>()
  const fsWatchers: Array<(error?: Error) => void> = []
  const steers: Array<Record<string, unknown>> = []
  const tools = new Map<string, unknown>([
    ['work_checkpoint', { name: 'work_checkpoint' }],
    ['read', { name: 'read' }],
    ['write', { name: 'write' }],
  ])
  const agent = {
    id: SESSION,
    session: {
      id: SESSION,
      header: { origin: 'root' as const, cwd: workspace },
      snapshotEvents: () => [],
    },
    ctx: { on: () => () => {} },
    steer: (message: unknown) => {
      steers.push(message as Record<string, unknown>)
    },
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
          watch: async (_target: unknown, changed: (error?: Error) => void) => {
            fsWatchers.push(changed)
            return async () => {}
          },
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
          get: (toolName: string) => tools.get(toolName),
          register: (definition: { name: string }) => {
            toolDefinitions.push(definition as Record<string, unknown>)
            tools.set(definition.name, definition)
            return () => tools.delete(definition.name)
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
    on: (name: string, listener: (...args: unknown[]) => unknown): (() => void) => {
      const list = listeners.get(name) ?? []
      list.push(listener)
      listeners.set(name, list)
      return () => {}
    },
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
    steers,
    emit: async (name: string, ...args: unknown[]): Promise<unknown> => {
      const registered = [...(listeners.get(name) ?? [])]
      if (name === 'agent/pre-step' || name === 'tools/pre-execute' || name === 'tools/execute') {
        const payload = args[0]
        let next = args[1] as () => unknown
        for (const listener of [...registered].reverse()) {
          const following = next
          next = () => listener(payload, following)
        }
        return await next()
      }
      let result: unknown
      for (const listener of registered) result = await listener(...args)
      return result
    },
    triggerFsChange: () => {
      for (const changed of [...fsWatchers]) changed()
    },
    watcherCount: () => fsWatchers.length,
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
    localReviewRecordPath({
      definition: 'spec-review',
      change: 'auth',
      scope: 'whole',
      phase: 'spec',
    }),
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

function commitAll(workspace: string, message: string): void {
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: workspace, stdio: 'ignore' })
  }
  git('add', '-A')
  git('commit', '-m', message)
}

async function writePortableApproval(
  workspace: string,
  taskText: string,
  overrides: Readonly<Record<string, unknown>> = {},
): Promise<string> {
  const taskId = taskIdOf(taskText)
  const changeDir = join(workspace, 'openspec', 'changes', 'auth')
  await mkdir(join(changeDir, 'reviews'), { recursive: true })
  await writeFile(
    join(changeDir, 'reviews', `${taskId}.json`),
    `${JSON.stringify({
      rule: 'task-review',
      change: 'auth',
      scope: 'task',
      taskId,
      digest: 'a'.repeat(64),
      verdict: 'PASS',
      findings: [],
      target: { provider: 'codex-subagent' },
      time: '2026-11-19T09:00:00.000Z',
      ...overrides,
    })}\n`,
    'utf8',
  )
  return taskId
}

async function twoTaskReviewWorkspace(): Promise<{
  readonly workspace: string
  readonly taskIds: readonly [string, string]
}> {
  const workspace = await gitWorkspace()
  const changeDir = join(workspace, 'openspec', 'changes', 'auth')
  await writeFile(
    join(changeDir, 'tasks.md'),
    '# Tasks\n\n## 1. Engine\n\n- [x] 1.1 First task\n- [x] 1.2 Second task\n',
    'utf8',
  )
  const first = await writePortableApproval(workspace, 'First task')
  const second = await writePortableApproval(workspace, 'Second task')
  commitAll(workspace, 'two approved tasks')
  return { workspace, taskIds: [first, second] }
}

async function reviewReadyIntegrationWorkspace(): Promise<string> {
  const workspace = await gitWorkspace()
  const changeDir = join(workspace, 'openspec', 'changes', 'auth')
  await writeFile(
    join(changeDir, 'tasks.md'),
    '# Tasks\n\n## 1. Lane\n\n- [x] 1.1 Add the engine\n',
    'utf8',
  )
  await writePortableApproval(workspace, 'Add the engine')
  commitAll(workspace, 'integration-ready change')
  const digest = await currentSpecDigest(workspace, 'auth')
  if (digest === undefined) throw new Error('the integration change digest is unavailable')
  const written = await writeLocalReviewRecord(workspace, {
    definition: 'spec-review',
    rule: 'spec-review',
    change: 'auth',
    phase: 'spec',
    scope: 'whole',
    digest,
    verdict: 'PASS',
    findings: [],
    target: { provider: 'codex-subagent' },
    reviewer: 'codex',
    time: '2026-11-19T09:00:00.000Z',
  })
  expect(written.ok).toBe(true)
  return workspace
}

function gate(): {
  readonly entered: () => void
  readonly enteredPromise: Promise<void>
  readonly release: () => void
  readonly releasePromise: Promise<void>
} {
  let enter!: () => void
  const enteredPromise = new Promise<void>((resolve) => {
    enter = resolve
  })
  let release!: () => void
  const releasePromise = new Promise<void>((resolve) => {
    release = resolve
  })
  return { entered: enter, enteredPromise, release, releasePromise }
}

async function emitPreStep(
  host: HostHarness,
  turn: number,
  step: number,
  messages: readonly unknown[],
): Promise<void> {
  await host.emit(
    'agent/pre-step',
    {
      agent: host.agent,
      turn,
      step,
      messages,
      signal: new AbortController().signal,
      modelSelection: { provider: 'p', model: 'm' },
    },
    async () => ({ kind: 'continue' }),
  )
}

async function emitToolResult(
  host: HostHarness,
  callId: string,
  name: string,
  args: Record<string, unknown> = {},
  content = 'ok',
): Promise<void> {
  await host.emit(
    'tools/result',
    { agent: host.agent, callId, name, arguments: args },
    { isError: false, content: [{ type: 'text', text: content }] },
  )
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

  it('captures a retro timeout obligation when the recent checkpoint still has an unfinished decision', async () => {
    const workspace = await gitWorkspace()
    const host = fakeHost(workspace)
    applyHost(host.ctx as never, { verify: { commands: [] } })
    const realSetTimeout = globalThis.setTimeout
    let release: (() => Promise<void>) | undefined
    try {
      await host.emit('agent/created', { agent: host.agent, source: 'fresh' })
      release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      })
      try {
        await emitPreStep(host, 1, 1, [
          {
            role: 'user',
            source: { kind: 'user' },
            content: [{ type: 'text', text: 'implement' }],
          },
        ])
        for (const callId of ['read-1', 'read-2', 'read-3']) {
          await emitToolResult(host, callId, 'read', { file_path: 'notes.md' })
        }
        await emitToolResult(host, 'write-1', 'write', { file_path: 'src/app.ts' })
        await emitToolResult(host, 'checkpoint-1', 'work_checkpoint', {}, 'checkpoint recorded')
        const sessionKey = createHash('sha256').update(SESSION).digest('hex').slice(0, 16)
        const checkpoint = join(workspace, '.dsh', 'work-checkpoints', sessionKey, '1.json')
        await mkdir(dirname(checkpoint), { recursive: true })
        await writeFile(
          checkpoint,
          JSON.stringify({
            version: 2,
            checkpoint: 'checkpoint-1',
            callId: 'checkpoint-1',
            revision: 1,
            turn: 1,
            outcome: 'continue',
            lanes: [],
            decisions: [],
            bottleneck: { id: 'guard', owner: 'lead', action: 'user_decision', blockingLanes: [] },
            next: 'wait for the answer',
          }),
          'utf8',
        )
        await host.emit('agent/turn-stopping', {
          agent: host.agent,
          turn: 1,
          signal: new AbortController().signal,
        })
        await vi.advanceTimersByTimeAsync(31_000)
        await host.emit('agent/status', { agent: host.agent, status: 'idle' })
        await release()
        release = undefined
        let historical: WorkflowRun | undefined
        for (let attempt = 0; attempt < 200 && historical === undefined; attempt += 1) {
          await vi.advanceTimersByTimeAsync(25)
          const runs = await listAuthenticatedRuns(workspace, auth())
          historical = runs.find((run) => run.definition.id === 'retro')
          if (historical === undefined) {
            await new Promise((resolve) => realSetTimeout(resolve, 10))
          }
        }
        expect(historical?.status).toBe('failed')
        expect(historical?.reason).toBe('unfulfilled (close preparation timeout)')
      } finally {
        vi.useRealTimers()
      }
    } finally {
      if (release !== undefined) await release().catch(() => undefined)
      vi.useRealTimers()
    }
  }, 120_000)

  it('does not record a historical retro failure after a completed checkpoint', async () => {
    const workspace = await gitWorkspace()
    const host = fakeHost(workspace)
    applyHost(host.ctx as never, { verify: { commands: [] } })
    const realSetTimeout = globalThis.setTimeout
    let release: (() => Promise<void>) | undefined
    try {
      await host.emit('agent/created', { agent: host.agent, source: 'fresh' })
      release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      })
      try {
        await emitPreStep(host, 1, 1, [
          {
            role: 'user',
            source: { kind: 'user' },
            content: [{ type: 'text', text: 'implement' }],
          },
        ])
        for (const callId of ['read-1', 'read-2', 'read-3']) {
          await emitToolResult(host, callId, 'read', { file_path: 'notes.md' })
        }
        await emitToolResult(host, 'write-1', 'write', { file_path: 'src/app.ts' })
        await emitToolResult(host, 'checkpoint-1', 'work_checkpoint', {}, 'checkpoint recorded')
        const sessionKey = createHash('sha256').update(SESSION).digest('hex').slice(0, 16)
        const checkpoint = join(workspace, '.dsh', 'work-checkpoints', sessionKey, '1.json')
        await mkdir(dirname(checkpoint), { recursive: true })
        await writeFile(
          checkpoint,
          JSON.stringify({ outcome: 'done', turn: 1, lanes: [], next: 'continue' }),
          'utf8',
        )
        await host.emit('agent/turn-stopping', {
          agent: host.agent,
          turn: 1,
          signal: new AbortController().signal,
        })
        await vi.advanceTimersByTimeAsync(31_000)
        await host.emit('agent/status', { agent: host.agent, status: 'idle' })
        await release()
        release = undefined
        for (let attempt = 0; attempt < 40; attempt += 1) {
          await vi.advanceTimersByTimeAsync(25)
          await new Promise((resolve) => realSetTimeout(resolve, 10))
        }
        const runs = await listAuthenticatedRuns(workspace, auth())
        expect(runs.filter((run) => run.definition.id === 'retro')).toHaveLength(0)
      } finally {
        vi.useRealTimers()
      }
    } finally {
      if (release !== undefined) await release().catch(() => undefined)
      vi.useRealTimers()
    }
  }, 120_000)

  it('drops a historical retro failure when later ask activity removes its applicability', async () => {
    const workspace = await gitWorkspace()
    const host = fakeHost(workspace)
    applyHost(host.ctx as never, { verify: { commands: [] } })
    const realSetTimeout = globalThis.setTimeout
    let release: (() => Promise<void>) | undefined
    try {
      await host.emit('agent/created', { agent: host.agent, source: 'fresh' })
      release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      })
      try {
        await emitPreStep(host, 1, 1, [
          {
            role: 'user',
            source: { kind: 'user' },
            content: [{ type: 'text', text: 'implement' }],
          },
        ])
        for (const callId of ['read-1', 'read-2', 'read-3']) {
          await emitToolResult(host, callId, 'read', { file_path: 'notes.md' })
        }
        await emitToolResult(host, 'write-1', 'write', { file_path: 'src/app.ts' })
        await host.emit('agent/turn-stopping', {
          agent: host.agent,
          turn: 1,
          signal: new AbortController().signal,
        })
        await vi.advanceTimersByTimeAsync(31_000)
        await emitToolResult(
          host,
          'ask-1',
          'ask_user_question',
          {},
          JSON.stringify({ pending: true, callId: 'ask-1' }),
        )
        await host.emit('agent/status', { agent: host.agent, status: 'idle' })
        await release()
        release = undefined
        for (let attempt = 0; attempt < 60; attempt += 1) {
          await vi.advanceTimersByTimeAsync(25)
          await new Promise((resolve) => realSetTimeout(resolve, 10))
        }
        expect(await listAuthenticatedRuns(workspace, auth())).toHaveLength(0)
      } finally {
        vi.useRealTimers()
      }
    } finally {
      if (release !== undefined) await release().catch(() => undefined)
      vi.useRealTimers()
    }
  }, 120_000)

  it('queues a verify timeout obligation only when commands are configured and no later check exists', async () => {
    const workspace = await gitWorkspace()
    const host = fakeHost(workspace)
    applyHost(host.ctx as never, { verify: { commands: ['pnpm check'] } })
    const realSetTimeout = globalThis.setTimeout
    let release: (() => Promise<void>) | undefined
    try {
      await host.emit('agent/created', { agent: host.agent, source: 'fresh' })
      release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      })
      try {
        await emitPreStep(host, 1, 1, [
          {
            role: 'user',
            source: { kind: 'user' },
            content: [{ type: 'text', text: 'implement' }],
          },
        ])
        await emitToolResult(host, 'write-1', 'write', { file_path: 'src/app.ts' })
        await host.emit('agent/turn-stopping', {
          agent: host.agent,
          turn: 1,
          signal: new AbortController().signal,
        })
        await vi.advanceTimersByTimeAsync(31_000)
        await host.emit('agent/status', { agent: host.agent, status: 'idle' })
        await release()
        release = undefined
        let historical: WorkflowRun | undefined
        for (let attempt = 0; attempt < 200 && historical === undefined; attempt += 1) {
          await vi.advanceTimersByTimeAsync(25)
          const runs = await listAuthenticatedRuns(workspace, auth())
          historical = runs.find((run) => run.definition.id === 'verify')
          if (historical === undefined) {
            await new Promise((resolve) => realSetTimeout(resolve, 10))
          }
        }
        expect(historical?.status).toBe('failed')
        expect(historical?.reason).toBe('unfulfilled (close preparation timeout)')
      } finally {
        vi.useRealTimers()
      }
    } finally {
      if (release !== undefined) await release().catch(() => undefined)
      vi.useRealTimers()
    }
  }, 120_000)

  it('interrupts a crashed run even when a FINDINGS record belongs to a previous attempt', async () => {
    const workspace = await gitWorkspace()
    const host = fakeHost(workspace)
    try {
      const digest = await currentSpecDigest(workspace, 'auth')
      if (digest === undefined) throw new Error('the test change digest is unavailable')
      const written = await writeLocalReviewRecord(workspace, {
        definition: 'spec-review',
        rule: 'spec-review',
        change: 'auth',
        phase: 'spec',
        scope: 'whole',
        digest,
        verdict: 'FINDINGS',
        findings: [
          {
            severity: 'P0',
            class: 'state-persistence',
            title: 'Previous attempt finding',
            evidence: 'old evidence',
            fix: 'repair',
          },
        ],
        target: { provider: 'codex-subagent' },
        reviewer: 'codex',
        runId: 'run-previous-attempt',
        time: new Date().toISOString(),
      })
      expect(written.ok).toBe(true)
      const crashed = createRun({
        definition: { id: 'spec-review', name: 'Whole-spec review', version: 1 },
        trigger: 'turn.stopping',
        session: SESSION,
        workspace,
        context: { name: 'auth' },
        steps: ['review'],
        now: 1_000,
        reviewKey: 'review:auth:whole:spec',
      })
      await writeRun(workspace, crashed, auth())
      applyHost(host.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
      })
      await waitFor(async () => {
        const stored = await readAuthenticatedRun(workspace, crashed.id, auth())
        return stored?.status === 'interrupted'
      }, 'crashed run interrupted despite previous attempt FINDINGS')
    } finally {
      host.dispose()
    }
  }, 120_000)

  it('uses fresh live coverage when a competing reservation appears during a resumed integration review', async () => {
    const workspace = await reviewReadyIntegrationWorkspace()
    const host = fakeHost(workspace)
    applyHost(host.ctx as never, {
      reviewers: { codex: { provider: 'codex-subagent' } },
    })
    try {
      const candidate = setRunStatus(
        createRun({
          definition: { id: 'integration-review', name: 'Integration review', version: 1 },
          trigger: 'turn.stopping',
          session: SESSION,
          workspace,
          context: { name: 'auth' },
          steps: ['review'],
          now: 1_000,
          reviewKey: 'review:auth:whole:integration',
        }),
        'interrupted',
        2_000,
        'the host restarted',
      )
      await writeRun(workspace, candidate, auth())
      const g = gate()
      faults.tasksGateSkip = 1
      faults.tasksGate = { entered: g.entered, release: g.releasePromise }
      const started = startWorkflows(host, {
        action: 'start',
        definitionId: 'integration-review',
        change: 'auth',
      })
      await g.enteredPromise
      const competitor = stampReviewPhase(
        createRun({
          definition: { id: 'integration-review', name: 'Integration review', version: 1 },
          trigger: 'turn.stopping',
          session: SESSION,
          workspace,
          context: { name: 'auth' },
          steps: ['review'],
          now: 3_000,
          reviewKey: 'review:auth:whole:integration',
        }),
        'review',
        { requestedAt: 3_100, admittedAt: 3_200 },
      )
      await writeRun(workspace, competitor, auth())
      g.release()
      const receipt = await started
      faults.tasksGate = undefined
      expect(receipt.runId).toBe(competitor.id)
      expect((await readAuthenticatedRun(workspace, candidate.id, auth()))?.status).toBe(
        'interrupted',
      )
    } finally {
      faults.tasksGate = undefined
    }
  }, 120_000)

  it('does not complete a recovered task review after another task approval changes before publish', async () => {
    const { workspace, taskIds } = await twoTaskReviewWorkspace()
    const run = createRun({
      definition: 'task-review',
      trigger: 'fs.change',
      session: SESSION,
      workspace,
      context: {
        name: 'auth',
        taskId: sectionRecordId('1'),
        section: '1',
        sectionTitle: 'Engine',
        taskIds: [...taskIds],
      },
      steps: ['review', 'complete-review'],
      now: 1_000,
      reviewKey: 'review:auth:section:1',
    })
    await writeRun(workspace, run, auth())
    await writeRun(workspace, settleStep(run, 'review', 'done', { at: 1_100 }), auth())
    const g = gate()
    faults.admissionGate = { entered: g.entered, release: g.releasePromise }
    applyHost(fakeHost(workspace).ctx as never, {
      reviewers: { codex: { provider: 'codex-subagent' } },
    })
    try {
      await g.enteredPromise
      const secondPath = join(
        workspace,
        'openspec',
        'changes',
        'auth',
        'reviews',
        `${taskIds[1]}.json`,
      )
      await writeFile(
        secondPath,
        `${JSON.stringify({
          rule: 'task-review',
          change: 'auth',
          scope: 'task',
          taskId: taskIds[1],
          digest: 'a'.repeat(64),
          verdict: 'FINDINGS',
          findings: [
            {
              severity: 'P0',
              class: 'state-persistence',
              title: 'changed approval',
              evidence: 'changed after preparation',
              fix: 're-review',
            },
          ],
          target: { provider: 'codex-subagent' },
          time: '2026-11-19T09:00:00.000Z',
        })}\n`,
        'utf8',
      )
      g.release()
      faults.admissionGate = undefined
      await new Promise((resolve) => setTimeout(resolve, 250))
      const stored = await readAuthenticatedRun(workspace, run.id, auth())
      expect(stored?.status).not.toBe('completed')
      expect(stored?.steps.find((step) => step.id === 'complete-review')?.state).not.toBe('done')
    } finally {
      faults.admissionGate = undefined
    }
  }, 120_000)

  it('does not complete a recovered task review after its local review record changes before publish', async () => {
    const { workspace, taskIds } = await twoTaskReviewWorkspace()
    const run = createRun({
      definition: 'task-review',
      trigger: 'fs.change',
      session: SESSION,
      workspace,
      context: {
        name: 'auth',
        taskId: sectionRecordId('1'),
        section: '1',
        sectionTitle: 'Engine',
        taskIds: [...taskIds],
      },
      steps: ['review', 'complete-review'],
      now: 1_000,
      reviewKey: 'review:auth:section:1',
    })
    await writeRun(workspace, run, auth())
    await writeRun(workspace, settleStep(run, 'review', 'done', { at: 1_100 }), auth())
    const recordPath = join(
      workspace,
      '.dsh',
      'workflows',
      'records',
      'task-review',
      'auth',
      'tasks',
      `${sectionRecordId('1')}.json`,
    )
    await mkdir(dirname(recordPath), { recursive: true })
    const localRecord = (digest: string): string =>
      `${JSON.stringify({
        definition: 'task-review',
        rule: 'task-review',
        change: 'auth',
        phase: 'task',
        scope: 'task',
        taskId: sectionRecordId('1'),
        taskIds: [...taskIds],
        digest,
        verdict: 'PASS',
        findings: [],
        target: { provider: 'codex-subagent' },
        reviewer: 'codex',
        runId: run.id,
        time: '2026-11-19T09:00:00.000Z',
      })}\n`
    await writeFile(recordPath, localRecord('b'.repeat(64)), 'utf8')
    const g = gate()
    faults.admissionGate = { entered: g.entered, release: g.releasePromise }
    applyHost(fakeHost(workspace).ctx as never, {
      reviewers: { codex: { provider: 'codex-subagent' } },
    })
    try {
      await g.enteredPromise
      await writeFile(recordPath, localRecord('c'.repeat(64)), 'utf8')
      g.release()
      faults.admissionGate = undefined
      await new Promise((resolve) => setTimeout(resolve, 250))
      const stored = await readAuthenticatedRun(workspace, run.id, auth())
      expect(stored?.status).not.toBe('completed')
      expect(stored?.steps.find((step) => step.id === 'complete-review')?.state).not.toBe('done')
    } finally {
      faults.admissionGate = undefined
    }
  }, 120_000)

  it('prepares automatic task selection outside workspace admission', async () => {
    const workspace = await gitWorkspace()
    const host = fakeHost(workspace)
    applyHost(host.ctx as never)
    try {
      await waitFor(() => host.watcherCount() > 0, 'workspace watcher attached')
      await writeFile(
        join(workspace, 'openspec', 'changes', 'auth', 'tasks.md'),
        '# Tasks\n\n## 1. Engine\n\n- [x] 1.1 Only task\n- [x] 1.2 Second task\n',
        'utf8',
      )
      const g = gate()
      // The first async plan read hashes the fs-change snapshot; the second is
      // reviewUnits selecting units for the event.
      faults.tasksGateSkip = 1
      faults.tasksGate = { entered: g.entered, release: g.releasePromise }
      host.triggerFsChange()
      await g.enteredPromise
      const releaseLock = await acquireFileLock(workspace, 'admission', {
        timeoutMs: 1_000,
        pollMs: 5,
      })
      await releaseLock()
      g.release()
      faults.tasksGate = undefined
      await waitFor(async () => {
        const text = await readFile(
          join(workspace, '.dsh', 'workflows', 'events', `${SESSION}.jsonl`),
          'utf8',
        ).catch(() => '')
        return text.includes('"kind":"fs.change"')
      }, 'fs.change event applied')
    } finally {
      faults.tasksGate = undefined
    }
  }, 120_000)

  it('computes the spec digest once across integration readiness and the condition context', async () => {
    const workspace = await reviewReadyIntegrationWorkspace()
    const digest = await currentSpecDigest(workspace, 'auth')
    expect(digest).toBeDefined()
    const readiness = await evaluateIntegrationReadiness({ workspace, change: 'auth' })
    expect(readiness.ready).toBe(true)
    expect(readiness.specDigest).toBe(digest)
    const provided = 'f'.repeat(64)
    const conditionContext = await buildConditionContext({
      workspace,
      change: 'auth',
      event: { kind: 'fs.change', path: 'openspec/changes/auth/proposal.md' },
      specDigest: provided,
      involved: true,
    })
    expect(conditionContext.digests.spec).toBe(provided)
  }, 120_000)

  it('releases admission while checking a stored policy refusal for an explicit start', async () => {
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
      const g = gate()
      faults.tasksGateSkip = 0
      faults.tasksGate = { entered: g.entered, release: g.releasePromise }
      const started = startWorkflows(host, {
        action: 'start',
        definitionId: 'spec-review',
        change: 'auth',
      })
      await g.enteredPromise
      const releaseLock = await acquireFileLock(workspace, 'admission', {
        timeoutMs: 1_000,
        pollMs: 5,
      })
      await releaseLock()
      g.release()
      const receipt = await started
      faults.tasksGate = undefined
      expect(receipt.status).toBe('failed')
      expect(receipt.reason).toContain('CYBER_POLICY')
    } finally {
      faults.tasksGate = undefined
    }
  }, 120_000)

  it('cancels a recovered-run reclaim admission wait when the close attempt stops', async () => {
    const { workspace, taskIds } = await twoTaskReviewWorkspace()
    const host = fakeHost(workspace)
    applyHost(host.ctx as never, {
      reviewers: { codex: { provider: 'codex-subagent' } },
    })
    try {
      await waitFor(() => host.watcherCount() > 0, 'workspace watcher attached')
      const reclaimRun = createRun({
        definition: 'task-review',
        trigger: 'fs.change',
        session: 'session-crashed',
        workspace,
        context: {
          name: 'auth',
          taskId: sectionRecordId('1'),
          section: '1',
          sectionTitle: 'Engine',
          taskIds: [...taskIds],
        },
        steps: ['review', 'complete-review'],
        now: 1_000,
        reviewKey: 'review:auth:section:1',
      })
      await writeRun(workspace, reclaimRun, auth())
      await writeRun(workspace, settleStep(reclaimRun, 'review', 'done', { at: 1_100 }), auth())
      // Two admissions complete the stop observation's own application; the
      // next admission attempt belongs to reclaimRecoveredRuns.
      faults.admissionHold = true
      faults.admissionAllow = 2
      faults.admissionAttempts = 0
      const stop = new AbortController()
      await host.emit('agent/turn-stopping', {
        agent: host.agent,
        turn: 1,
        signal: stop.signal,
      })
      await waitFor(
        () => faults.admissionAttempts > 2,
        'reclaimRecoveredRuns waiting for admission',
        8_000,
      )
      stop.abort()
      await new Promise((resolve) => setTimeout(resolve, 120))
      const afterAbort = faults.admissionAttempts
      await new Promise((resolve) => setTimeout(resolve, 200))
      expect(faults.admissionAttempts).toBe(afterAbort)
      expect((await readAuthenticatedRun(workspace, reclaimRun.id, auth()))?.status).toBe('running')
    } finally {
      faults.admissionHold = false
    }
  }, 120_000)
})
