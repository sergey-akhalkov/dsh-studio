import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HostAuth } from '../../src/host/host-auth.ts'
import { apply, type WorkflowsObservers } from '../../src/host/index.ts'
import {
  createRun,
  listAuthenticatedRuns,
  stampReviewPhase,
  writeRun,
} from '../../src/host/runs.ts'
import { HostHeavyTasks } from '../../src/host/runtime/integration-worker.ts'
import { taskIdOf } from '../../src/host/tasks.ts'

const KEY = 'a'.repeat(64)
const realSetTimeout = globalThis.setTimeout
const DIRECTORIES: string[] = []
const HOSTS: Array<{ dispose(): void }> = []

const faults = vi.hoisted(() => ({
  readHits: new Map<string, number>(),
  pauseReadMatch: undefined as string | undefined,
  pauseReadAt: 0,
  pauseReadGate: undefined as Promise<void> | undefined,
  onReadPaused: undefined as (() => void) | undefined,
  admissionAcquisitions: 0,
}))

const settlementFaults = vi.hoisted(() => ({
  gate: undefined as Promise<void> | undefined,
  onPaused: undefined as (() => void) | undefined,
  paused: false,
  count: 0,
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    readFile: (async (...args: Parameters<typeof actual.readFile>) => {
      const target = String(args[0]).replaceAll('\\', '/')
      const match = faults.pauseReadMatch
      if (match !== undefined && target.includes(match)) {
        const count = (faults.readHits.get(match) ?? 0) + 1
        faults.readHits.set(match, count)
        if (count === faults.pauseReadAt && faults.pauseReadGate !== undefined) {
          const wait = faults.pauseReadGate
          faults.pauseReadGate = undefined
          faults.onReadPaused?.()
          await wait
        }
      }
      return actual.readFile(...args)
    }) as typeof actual.readFile,
  }
})

vi.mock('../../src/host/admission-lock.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/host/admission-lock.ts')>()
  return {
    ...actual,
    acquireFileLock: (async (
      workspace: string,
      name: string,
      options?: Parameters<typeof actual.acquireFileLock>[2],
    ) => {
      if (name === 'admission') faults.admissionAcquisitions += 1
      return actual.acquireFileLock(workspace, name, options)
    }) as typeof actual.acquireFileLock,
  }
})

vi.mock('../../src/host/review-restart.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/host/review-restart.ts')>()
  return {
    ...actual,
    readUnitReviewRecord: async (
      ...args: Parameters<typeof actual.readUnitReviewRecord>
    ): Promise<Awaited<ReturnType<typeof actual.readUnitReviewRecord>>> => {
      if (settlementFaults.gate !== undefined) {
        const wait = settlementFaults.gate
        settlementFaults.gate = undefined
        settlementFaults.count += 1
        settlementFaults.paused = true
        settlementFaults.onPaused?.()
        await wait
      }
      return await actual.readUnitReviewRecord(...args)
    },
  }
})

type Listener = (...args: unknown[]) => unknown

let workspace = ''
let previousHome: string | undefined
let previousKey: string | undefined

beforeEach(async () => {
  previousHome = process.env.DSH_HOME
  previousKey = process.env.DSH_WORKFLOWS_HOST_KEY
  const root = await mkdtemp(join(tmpdir(), 'workflows-review-transaction-'))
  DIRECTORIES.push(root)
  const home = join(root, 'dsh-home')
  workspace = join(root, 'workspace')
  await mkdir(home, { recursive: true })
  await mkdir(workspace, { recursive: true })
  process.env.DSH_HOME = home
  process.env.DSH_WORKFLOWS_HOST_KEY = KEY
  faults.readHits.clear()
  faults.pauseReadMatch = undefined
  faults.pauseReadAt = 0
  faults.pauseReadGate = undefined
  faults.onReadPaused = undefined
  faults.admissionAcquisitions = 0
  settlementFaults.gate = undefined
  settlementFaults.onPaused = undefined
  settlementFaults.paused = false
  settlementFaults.count = 0
})

afterEach(async () => {
  vi.restoreAllMocks()
  for (const host of HOSTS.splice(0)) host.dispose()
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  if (previousKey === undefined) delete process.env.DSH_WORKFLOWS_HOST_KEY
  else process.env.DSH_WORKFLOWS_HOST_KEY = previousKey
  for (const directory of DIRECTORIES.splice(0).reverse()) {
    await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }).catch(
      () => undefined,
    )
  }
})

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => realSetTimeout(resolve, ms))
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition')
    await sleep(10)
  }
}

interface FakeHost {
  readonly ctx: Record<string, unknown>
  readonly agents: Map<string, Record<string, unknown>>
  readonly toolDefinitions: Array<Record<string, unknown>>
  readonly steers: Array<{ session: string; id: string; text: string }>
  readonly emit: (name: string, ...args: unknown[]) => Promise<unknown>
  dispose(): void
}

function fakeHost(ws: string, sessions: readonly string[], subagents?: unknown): FakeHost {
  const listeners = new Map<string, Listener[]>()
  const disposers: Array<() => void> = []
  const provided = new Map<string, unknown>()
  const tools = new Map<string, unknown>()
  const toolDefinitions: Array<Record<string, unknown>> = []
  const steers: Array<{ session: string; id: string; text: string }> = []
  const add = (name: string, listener: Listener): (() => void) => {
    const list = listeners.get(name) ?? []
    list.push(listener)
    listeners.set(name, list)
    return () => {
      const current = listeners.get(name)
      const index = current?.indexOf(listener) ?? -1
      if (index >= 0) current?.splice(index, 1)
    }
  }
  const agents = new Map<string, Record<string, unknown>>()
  for (const id of sessions) {
    agents.set(id, {
      id,
      status: 'idle',
      session: {
        id,
        header: { origin: 'root' as const, cwd: ws },
        snapshotEvents: () => [],
      },
      ctx: { on: (name: string, listener: Listener) => add(name, listener) },
      steer: (message: { id?: string; content?: Array<{ text?: string }> }) => {
        steers.push({
          session: id,
          id: String(message.id ?? ''),
          text: (message.content ?? []).map((block) => block.text ?? '').join(''),
        })
      },
      inject: () => {},
      inbox: { remove: () => true },
    })
  }
  if (subagents !== undefined) provided.set('subagents', subagents)
  const ctx = {
    systemPrompt: { context: () => () => undefined },
    get(name: string): unknown {
      if (name === 'agents') {
        return {
          get: (id: string) => agents.get(id),
          list: () => [...agents.values()],
        }
      }
      if (name === 'workingDirectory') return { get: () => ws }
      if (name === 'fs') {
        return {
          resolve: async (path: string) => ({ targetKey: path }),
          watch: async () => async () => undefined,
        }
      }
      if (name === 'connection') return { fetch: { register: () => () => undefined } }
      if (name === 'systemPrompt') return { context: () => () => undefined }
      if (name === 'tools') {
        return {
          get: (toolName: string) => tools.get(toolName),
          register: (definition: { name: string }) => {
            tools.set(definition.name, definition)
            toolDefinitions.push(definition as unknown as Record<string, unknown>)
            return () => {
              tools.delete(definition.name)
              const index = toolDefinitions.indexOf(
                definition as unknown as Record<string, unknown>,
              )
              if (index >= 0) toolDefinitions.splice(index, 1)
            }
          },
        }
      }
      if (name === 'commands') return { register: () => () => undefined }
      if (provided.has(name)) return provided.get(name)
      return undefined
    },
    provide(name: string, value: unknown): void {
      provided.set(name, value)
    },
    on(name: string, listener: Listener): () => void {
      return add(name, listener)
    },
    effect(callback: () => () => void): () => void {
      const cleanup = callback()
      if (typeof cleanup === 'function') disposers.push(cleanup)
      return () => undefined
    },
  }
  const emit = async (name: string, ...args: unknown[]): Promise<unknown> => {
    const registered = [...(listeners.get(name) ?? [])]
    let result: unknown
    for (const listener of registered) result = await listener(...args)
    return result
  }
  const dispose = (): void => {
    for (const cleanup of disposers.splice(0).reverse()) cleanup()
    listeners.clear()
  }
  const host = { ctx, agents, toolDefinitions, steers, emit, dispose }
  HOSTS.push(host)
  return host
}

function reviewerStub(): {
  runtime: Record<string, unknown>
  prompts: string[]
  releases: Array<() => void>
} {
  const prompts: string[] = []
  const releases: Array<() => void> = []
  const runtime = {
    getProvider: (provider: string) => (provider === 'codex-subagent' ? {} : undefined),
    startActivation: async (spec: { prompt: Array<{ text: string }> }) => {
      const text = spec.prompt.map((block) => block.text).join('\n')
      prompts.push(text)
      const digest = /- Digest: ([a-f0-9]{64})/u.exec(text)?.[1] ?? ''
      const pending = new Promise<void>((resolve) => {
        releases.push(resolve)
      })
      return {
        childId: `child-${String(prompts.length)}`,
        result: pending.then(() => ({
          output: [
            {
              type: 'text',
              text: `\`\`\`json\n${JSON.stringify({ digest, verdict: 'PASS', findings: [] })}\n\`\`\``,
            },
          ],
          stopReason: 'completed',
        })),
        dispose: async () => {},
      }
    },
  }
  return { runtime, prompts, releases }
}

function workflowsTool(host: FakeHost): {
  execute: (
    args: Record<string, unknown>,
    exec: { agent: unknown; signal?: AbortSignal },
  ) => Promise<{ text: string }>
} {
  const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as
    | {
        execute: (
          args: Record<string, unknown>,
          exec: { agent: unknown; signal?: AbortSignal },
        ) => Promise<{ text: string }>
      }
    | undefined
  if (tool === undefined) throw new Error('the workflows tool is missing')
  return tool
}

async function taskRuns(definitionId: string): Promise<number> {
  const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
  const listing = await listAuthenticatedRuns(workspace, auth)
  return listing.filter((run) => run.definition.id === definitionId).length
}

interface Receipt {
  readonly requestId: string
  readonly status: string
  readonly ok?: boolean
  readonly reason?: string
  readonly runId?: string
}

async function settleReceipt(host: FakeHost, session: string, text: string): Promise<Receipt> {
  const submitted = JSON.parse(text) as { requestId: string }
  const service = (host.ctx as { get: (name: string) => unknown }).get(
    'workflowsMutationReceipts',
  ) as
    | {
        receipt: (
          scope: { workspace: string; session: string },
          requestId: string,
        ) => Receipt | undefined
      }
    | undefined
  if (service === undefined) throw new Error('the workflows mutation receipt service is missing')
  let receipt: Receipt | undefined
  await waitFor(() => {
    receipt = service.receipt({ workspace, session }, submitted.requestId)
    return receipt !== undefined && receipt.status !== 'submitted'
  })
  return receipt as Receipt
}

async function seedTaskChange(session: string, sectionTasks = ['Task']): Promise<void> {
  const change = join(workspace, 'openspec', 'changes', 'auth')
  await mkdir(join(change, 'specs', 'auth'), { recursive: true })
  await writeFile(join(workspace, '.gitignore'), '.dsh/\n', 'utf8')
  await writeFile(join(change, 'proposal.md'), '# Proposal\n', 'utf8')
  await writeFile(join(change, 'design.md'), '# Design\n', 'utf8')
  await writeFile(join(change, 'specs', 'auth', 'spec.md'), '# Spec\n', 'utf8')
  const lines = sectionTasks.map((text, index) => `- [x] 1.${String(index + 1)} ${text}`)
  await writeFile(
    join(change, 'tasks.md'),
    `# Tasks\n\n## 1. Engine\n\n${lines.join('\n')}\n`,
    'utf8',
  )
  await writeFile(
    join(workspace, 'openspec', 'review-approval.json'),
    JSON.stringify({ version: 1, archiveGate: true }),
    'utf8',
  )
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: workspace, stdio: 'ignore' })
  }
  git('init')
  git('config', 'user.name', 'repair')
  git('config', 'user.email', 'repair@example.test')
  git('add', '-A')
  git('commit', '-m', 'init')
  const involvement = join(workspace, '.dsh', 'workflows', 'involvement')
  await mkdir(involvement, { recursive: true })
  await writeFile(
    join(involvement, `${session}.json`),
    `${JSON.stringify({ changes: ['auth'], at: 1 })}\n`,
    'utf8',
  )
}

async function seedIntegrationWorkspace(initialConflict: 'A' | 'B' = 'A'): Promise<{
  conflictA: { baseHead: string; branchHead: string }
  conflictB: { baseHead: string; branchHead: string }
  conflictC: { baseHead: string; branchHead: string }
  writeConflict: (conflict: { baseHead: string; branchHead: string }) => Promise<void>
}> {
  execFileSync('git', ['init', '-b', 'main'], { cwd: workspace })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: workspace })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: workspace })
  await mkdir(join(workspace, 'openspec', 'changes', 'auth', 'reviews'), { recursive: true })
  await writeFile(join(workspace, '.gitignore'), '.dsh/\n', 'utf8')
  const taskText = 'Integration task'
  const taskId = createHash('sha256').update(taskText).digest('hex').slice(0, 16)
  await writeFile(
    join(workspace, 'openspec', 'changes', 'auth', 'tasks.md'),
    `# Tasks\n\n## 1. Lane (lane 1, owns \`src/**\`)\n\n- [x] 1.1 ${taskText}\n`,
    'utf8',
  )
  await writeFile(
    join(workspace, 'openspec', 'changes', 'auth', 'reviews', `${taskId}.json`),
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
    'utf8',
  )
  execFileSync('git', ['add', '-A'], { cwd: workspace })
  execFileSync('git', ['commit', '-m', 'base'], { cwd: workspace })
  const baseHead = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: workspace,
    encoding: 'utf8',
  }).trim()
  await mkdir(join(workspace, 'src'), { recursive: true })
  await writeFile(join(workspace, 'src', 'resolved.ts'), 'export const resolved = 1\n', 'utf8')
  execFileSync('git', ['add', '-A'], { cwd: workspace })
  execFileSync('git', ['commit', '-m', 'resolution'], { cwd: workspace })
  const currentHead = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: workspace,
    encoding: 'utf8',
  }).trim()
  const { currentSpecDigest } = await import('../../src/host/evidence.ts')
  const specDigest = await currentSpecDigest(workspace, 'auth')
  if (specDigest === undefined) throw new Error('missing spec digest')
  const specDir = join(workspace, '.dsh', 'workflows', 'records', 'spec-review', 'auth')
  await mkdir(specDir, { recursive: true })
  await writeFile(
    join(specDir, 'spec.json'),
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
    'utf8',
  )
  const mergeDir = join(workspace, '.dsh', 'workflows', 'records', 'integration-review', 'auth')
  await mkdir(mergeDir, { recursive: true })
  const conflictA = { baseHead, branchHead: baseHead }
  const conflictB = { baseHead, branchHead: currentHead }
  const conflictC = { baseHead: currentHead, branchHead: baseHead }
  const writeConflict = async (conflict: {
    baseHead: string
    branchHead: string
  }): Promise<void> => {
    await writeFile(
      join(mergeDir, 'merge.json'),
      `${JSON.stringify({
        version: 1,
        baseRef: 'main',
        baseHead,
        branchHead: baseHead,
        state: 'review-required',
        conflictAt: conflict,
      })}\n`,
      'utf8',
    )
  }
  await writeConflict(initialConflict === 'A' ? conflictA : conflictB)
  return { conflictA, conflictB, conflictC, writeConflict }
}

describe('review admission transaction', () => {
  it('handles a whole-scope candidate appearing before recapture with one digest and no new run', async () => {
    const { conflictA, conflictB, writeConflict } = await seedIntegrationWorkspace('B')
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const stub = reviewerStub()
    const host = fakeHost(workspace, ['session-1'], stub.runtime)
    apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
    await sleep(200)
    const reserved = stampReviewPhase(
      createRun({
        definition: 'integration-review',
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace,
        context: { name: 'auth', resolutionConflict: conflictA },
        steps: ['review'],
        now: 1_000,
      }),
      'review',
      { requestedAt: 1_001, admittedAt: 1_002 },
    )
    await writeRun(workspace, reserved, auth)
    let pausedResolve: (() => void) | undefined
    const paused = new Promise<void>((resolve) => {
      pausedResolve = resolve
    })
    let releaseDigest: (() => void) | undefined
    const digestGate = new Promise<void>((resolve) => {
      releaseDigest = resolve
    })
    const digestCalls: string[] = []
    const originalRun = HostHeavyTasks.prototype.run
    vi.spyOn(HostHeavyTasks.prototype, 'run').mockImplementation(function (
      this: HostHeavyTasks,
      task: Parameters<HostHeavyTasks['run']>[0],
      payload: Parameters<HostHeavyTasks['run']>[1],
      options?: Parameters<HostHeavyTasks['run']>[2],
    ) {
      digestCalls.push(String(task))
      if (
        task === 'evidence/spec-digest' &&
        digestCalls.filter((entry) => entry === task).length === 1
      ) {
        pausedResolve?.()
        return digestGate.then(() =>
          (originalRun as (...args: unknown[]) => Promise<unknown>).call(
            this,
            task,
            payload,
            options,
          ),
        ) as ReturnType<HostHeavyTasks['run']>
      }
      return (originalRun as (...args: unknown[]) => Promise<unknown>).call(
        this,
        task,
        payload,
        options,
      ) as ReturnType<HostHeavyTasks['run']>
    })
    const tool = workflowsTool(host)
    try {
      const started = tool.execute(
        {
          action: 'start',
          definitionId: 'integration-review',
          change: 'auth',
          requestId: 'req-candidate-appears',
        },
        { agent: host.agents.get('session-1'), signal: new AbortController().signal },
      )
      await paused
      const appeared = stampReviewPhase(
        createRun({
          definition: 'integration-review',
          trigger: 'turn.stopping',
          session: 'session-1',
          workspace,
          context: { name: 'auth', resolutionConflict: conflictB },
          steps: ['review'],
          now: 2_000,
        }),
        'review',
        { requestedAt: 2_001, admittedAt: 2_002 },
      )
      await writeConflict(conflictB)
      await writeRun(workspace, appeared, auth)
      releaseDigest?.()
      const startedResult = await started
      await settleReceipt(host, 'session-1', startedResult.text)
      expect(digestCalls.filter((entry) => entry === 'evidence/spec-digest')).toHaveLength(1)
      const stored = await listAuthenticatedRuns(workspace, auth)
      const integration = stored.filter((run) => run.definition.id === 'integration-review')
      expect(integration).toHaveLength(2)
      expect(integration.some((run) => run.id === appeared.id)).toBe(true)
      expect(integration.some((run) => run.id === reserved.id)).toBe(true)
    } finally {
      releaseDigest?.()
      for (const release of stub.releases.splice(0)) release()
    }
  })

  it('re-prepares moving integration conflict heads before reserving a fresh run', async () => {
    const { conflictB, writeConflict } = await seedIntegrationWorkspace('A')
    let pausedResolve: (() => void) | undefined
    const paused = new Promise<void>((resolve) => {
      pausedResolve = resolve
    })
    let releaseRead: (() => void) | undefined
    faults.pauseReadMatch = '/integration-review/auth/merge.json'
    faults.pauseReadAt = 3
    faults.pauseReadGate = new Promise<void>((resolve) => {
      releaseRead = resolve
    })
    faults.onReadPaused = () => pausedResolve?.()
    const stub = reviewerStub()
    const host = fakeHost(workspace, ['session-1'], stub.runtime)
    apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
    const tool = workflowsTool(host)
    try {
      const started = tool.execute(
        {
          action: 'start',
          definitionId: 'integration-review',
          change: 'auth',
          requestId: 'req-conflict-moves',
        },
        { agent: host.agents.get('session-1'), signal: new AbortController().signal },
      )
      await paused
      await writeConflict(conflictB)
      faults.pauseReadMatch = undefined
      releaseRead?.()
      await started
      await waitFor(async () => (await taskRuns('integration-review')) === 1)
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const stored = await listAuthenticatedRuns(workspace, auth)
      const run = stored.find((entry) => entry.definition.id === 'integration-review')
      expect(run?.context.resolutionConflict).toEqual(conflictB)
    } finally {
      faults.pauseReadMatch = undefined
      releaseRead?.()
      for (const release of stub.releases.splice(0)) release()
    }
  })

  it('re-prepares conflict heads moved again during coverage before reservation', async () => {
    const { conflictA, conflictC, writeConflict } = await seedIntegrationWorkspace('B')
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const stub = reviewerStub()
    const host = fakeHost(workspace, ['session-1'], stub.runtime)
    apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
    await sleep(200)
    const reserved = stampReviewPhase(
      createRun({
        definition: 'integration-review',
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace,
        context: { name: 'auth', resolutionConflict: conflictA },
        steps: ['review'],
        now: 1_000,
      }),
      'review',
      { requestedAt: 1_001, admittedAt: 1_002 },
    )
    await writeRun(workspace, reserved, auth)
    let pausedResolve: (() => void) | undefined
    const paused = new Promise<void>((resolve) => {
      pausedResolve = resolve
    })
    let releaseDigest: (() => void) | undefined
    const digestGate = new Promise<void>((resolve) => {
      releaseDigest = resolve
    })
    let held = false
    const originalRun = HostHeavyTasks.prototype.run
    vi.spyOn(HostHeavyTasks.prototype, 'run').mockImplementation(function (
      this: HostHeavyTasks,
      task: Parameters<HostHeavyTasks['run']>[0],
      payload: Parameters<HostHeavyTasks['run']>[1],
      options?: Parameters<HostHeavyTasks['run']>[2],
    ) {
      if (task === 'evidence/spec-digest' && !held) {
        held = true
        pausedResolve?.()
        return digestGate.then(() =>
          (originalRun as (...args: unknown[]) => Promise<unknown>).call(
            this,
            task,
            payload,
            options,
          ),
        ) as ReturnType<HostHeavyTasks['run']>
      }
      return (originalRun as (...args: unknown[]) => Promise<unknown>).call(
        this,
        task,
        payload,
        options,
      ) as ReturnType<HostHeavyTasks['run']>
    })
    const tool = workflowsTool(host)
    try {
      const started = tool.execute(
        {
          action: 'start',
          definitionId: 'integration-review',
          change: 'auth',
          requestId: 'req-conflict-moves-again',
        },
        { agent: host.agents.get('session-1'), signal: new AbortController().signal },
      )
      await paused
      await writeConflict(conflictC)
      releaseDigest?.()
      const startedResult = await started
      await settleReceipt(host, 'session-1', startedResult.text)
      const stored = await listAuthenticatedRuns(workspace, auth)
      const integration = stored.filter((entry) => entry.definition.id === 'integration-review')
      expect(integration).toHaveLength(2)
      const created = integration.find((entry) => entry.id !== reserved.id)
      expect(created?.context.resolutionConflict).toEqual(conflictC)
    } finally {
      releaseDigest?.()
      for (const release of stub.releases.splice(0)) release()
    }
  })

  it('skips every whole-scope digest when no eligible live candidate exists', async () => {
    await seedTaskChange('session-1')
    const stub = reviewerStub()
    const host = fakeHost(workspace, ['session-1'], stub.runtime)
    apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
    const tool = workflowsTool(host)
    const digestCalls: string[] = []
    const originalRun = HostHeavyTasks.prototype.run
    vi.spyOn(HostHeavyTasks.prototype, 'run').mockImplementation(function (
      this: HostHeavyTasks,
      task: Parameters<HostHeavyTasks['run']>[0],
      payload: Parameters<HostHeavyTasks['run']>[1],
      options?: Parameters<HostHeavyTasks['run']>[2],
    ) {
      digestCalls.push(String(task))
      return (originalRun as (...args: unknown[]) => Promise<unknown>).call(
        this,
        task,
        payload,
        options,
      ) as ReturnType<HostHeavyTasks['run']>
    })
    try {
      await tool.execute(
        {
          action: 'start',
          definitionId: 'spec-review',
          change: 'auth',
          requestId: 'req-empty-whole',
        },
        { agent: host.agents.get('session-1'), signal: new AbortController().signal },
      )
      await waitFor(async () => (await taskRuns('spec-review')) === 1)
      expect(digestCalls.filter((entry) => entry === 'evidence/spec-digest')).toHaveLength(0)
      // One pre-start wait and one reacquire after the outside-admission
      // policy-refusal preparation; no whole-scope digest is computed.
      expect(faults.admissionAcquisitions).toBe(2)
    } finally {
      for (const release of stub.releases.splice(0)) release()
    }
  })

  it('admits only one of two concurrent automatic task starts and activates one reviewer', async () => {
    const sessionOne = 'session-1'
    const sessionTwo = 'session-2'
    const sessions = [sessionOne, sessionTwo]
    await seedTaskChange(sessionOne)
    const involvement = join(workspace, '.dsh', 'workflows', 'involvement')
    await writeFile(
      join(involvement, `${sessionTwo}.json`),
      `${JSON.stringify({ changes: ['auth'], at: 2 })}\n`,
      'utf8',
    )
    let pausedResolve: (() => void) | undefined
    const paused = new Promise<void>((resolve) => {
      pausedResolve = resolve
    })
    let releaseSettlement: (() => void) | undefined
    settlementFaults.gate = new Promise<void>((resolve) => {
      releaseSettlement = resolve
    })
    settlementFaults.onPaused = () => pausedResolve?.()
    const stub = reviewerStub()
    const host = fakeHost(workspace, sessions, stub.runtime)
    const persisted: string[] = []
    apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } }, {
      runPersisted: (_ws, run) => {
        if (run.definition.id === 'task-review') persisted.push(run.id)
      },
    } satisfies WorkflowsObservers)
    await sleep(150)
    const listener = host.emit.bind(host)
    const close = async (session: string): Promise<void> => {
      await listener('agent/turn-stopping', {
        agent: host.agents.get(session),
        turn: 1,
        signal: new AbortController().signal,
      })
    }
    try {
      const first = close(sessionOne)
      const second = close(sessionTwo)
      await paused
      await sleep(50)
      releaseSettlement?.()
      await Promise.all([first, second])
      await waitFor(async () => (await taskRuns('task-review')) === 1)
      await waitFor(() => stub.releases.length > 0)
      expect(persisted.length).toBe(1)
      expect(await taskRuns('task-review')).toBe(1)
      expect(stub.prompts.length).toBe(1)
    } finally {
      releaseSettlement?.()
      for (const release of stub.releases.splice(0)) release()
    }
  }, 30_000)

  it('admits one of two concurrent whole-scope starts and reuses the live winner', async () => {
    await seedTaskChange('session-1')
    const stub = reviewerStub()
    const host = fakeHost(workspace, ['session-1'], stub.runtime)
    apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
    const tool = workflowsTool(host)
    const start = (requestId: string): Promise<{ text: string }> =>
      tool.execute(
        { action: 'start', definitionId: 'spec-review', change: 'auth', requestId },
        { agent: host.agents.get('session-1'), signal: new AbortController().signal },
      )
    try {
      const [first, second] = await Promise.all([start('req-whole-one'), start('req-whole-two')])
      const [firstReceipt, secondReceipt] = await Promise.all([
        settleReceipt(host, 'session-1', first.text),
        settleReceipt(host, 'session-1', second.text),
      ])
      expect(firstReceipt.ok).toBe(true)
      expect(secondReceipt.ok).toBe(true)
      await waitFor(async () => (await taskRuns('spec-review')) === 1)
      await waitFor(() => stub.prompts.length === 1)
      expect(await taskRuns('spec-review')).toBe(1)
      expect(stub.prompts.length).toBe(1)
    } finally {
      for (const release of stub.releases.splice(0)) release()
    }
  })

  it('refuses a partial task overlap with the covering run id and creates no new run', async () => {
    await seedTaskChange('session-1', ['Task A', 'Task B'])
    const stub = reviewerStub()
    const host = fakeHost(workspace, ['session-1'], stub.runtime)
    apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
    const tool = workflowsTool(host)
    try {
      await tool.execute(
        {
          action: 'start',
          definitionId: 'task-review',
          change: 'auth',
          task: 'Task A',
          requestId: 'req-task-a',
        },
        { agent: host.agents.get('session-1'), signal: new AbortController().signal },
      )
      await waitFor(async () => (await taskRuns('task-review')) === 1)
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const stored = await listAuthenticatedRuns(workspace, auth)
      const covering = stored.find((entry) => entry.definition.id === 'task-review')
      if (covering === undefined) throw new Error('missing covering run')
      await waitFor(() => stub.prompts.length === 1)
      const refused = await tool.execute(
        {
          action: 'start',
          definitionId: 'task-review',
          change: 'auth',
          section: '1',
          requestId: 'req-section-overlap',
        },
        { agent: host.agents.get('session-1'), signal: new AbortController().signal },
      )
      const receipt = await settleReceipt(host, 'session-1', refused.text)
      expect(receipt.ok).toBe(false)
      expect(receipt.reason ?? '').toContain(covering.id)
      expect(await taskRuns('task-review')).toBe(1)
      expect(stub.prompts.length).toBe(1)
      expect(taskIdOf('Task A')).not.toBe('')
    } finally {
      for (const release of stub.releases.splice(0)) release()
    }
  })
})
