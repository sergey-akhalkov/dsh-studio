import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { acquireFileLock } from '../../src/host/admission-lock.ts'
import { HostAuth } from '../../src/host/host-auth.ts'
import { apply, type WorkflowsObservers } from '../../src/host/index.ts'
import {
  commitConflictObligation,
  mergeStatePath,
  readMergeState,
  writeMergeState,
} from '../../src/host/merge-authorization.ts'
import {
  createRun,
  readAuthenticatedRun,
  runPath,
  setRunStatus,
  writeRun,
} from '../../src/host/runs.ts'
import { sectionRecordId, taskIdOf } from '../../src/host/tasks.ts'

const KEY = 'a'.repeat(64)
const TASK_TEXT = 'Only task'
const TASK_ID = taskIdOf(TASK_TEXT)
const CRASHED_SESSION = 'session-crashed'
const DIRECTORIES: string[] = []
const HOSTS: Array<{ dispose(): void }> = []
const realSetTimeout = globalThis.setTimeout

const reviewReadFaults = vi.hoisted(() => ({
  gate: undefined as Promise<void> | undefined,
  onPaused: undefined as (() => void) | undefined,
  paused: false,
}))

vi.mock('../../src/host/review-restart.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/host/review-restart.ts')>()
  return {
    ...actual,
    readUnitReviewRecord: async (
      ...args: Parameters<typeof actual.readUnitReviewRecord>
    ): Promise<Awaited<ReturnType<typeof actual.readUnitReviewRecord>>> => {
      const result = await actual.readUnitReviewRecord(...args)
      if (reviewReadFaults.gate !== undefined) {
        const wait = reviewReadFaults.gate
        reviewReadFaults.gate = undefined
        reviewReadFaults.paused = true
        reviewReadFaults.onPaused?.()
        await wait
      }
      return result
    },
  }
})

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => realSetTimeout(resolve, ms))
}

function armReviewReadPause(): { paused: Promise<void>; release: () => void } {
  let resolvePaused: (() => void) | undefined
  let resolveGate: (() => void) | undefined
  const paused = new Promise<void>((resolve) => {
    resolvePaused = resolve
  })
  const gate = new Promise<void>((resolve) => {
    resolveGate = resolve
  })
  reviewReadFaults.paused = false
  reviewReadFaults.gate = gate
  reviewReadFaults.onPaused = () => resolvePaused?.()
  return { paused, release: () => resolveGate?.() }
}

type Listener = (...args: unknown[]) => unknown

interface FakeHost {
  readonly ctx: Record<string, unknown>
  readonly agents: Map<string, Record<string, unknown>>
  readonly listeners: Map<string, Listener[]>
  readonly emit: (name: string, ...args: unknown[]) => Promise<unknown>
  dispose(): void
}

function fakeHost(workspace: string, sessionIds: readonly string[]): FakeHost {
  const listeners = new Map<string, Listener[]>()
  const disposers: Array<() => void> = []
  const provided = new Map<string, unknown>()
  const tools = new Map<string, unknown>()
  const agents = new Map<string, Record<string, unknown>>()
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
  for (const id of sessionIds) {
    agents.set(id, {
      id,
      status: 'idle',
      session: {
        id,
        header: { origin: 'root' as const, cwd: workspace },
        snapshotEvents: () => [],
      },
      ctx: { on: () => () => undefined },
      steer: () => undefined,
      inject: () => undefined,
      inbox: { remove: () => true },
    })
  }
  const ctx: Record<string, unknown> = {
    systemPrompt: { context: () => () => undefined },
    get(name: string): unknown {
      if (name === 'agents') {
        return { get: (id: string) => agents.get(id), list: () => [...agents.values()] }
      }
      if (name === 'workingDirectory') return { get: () => workspace }
      if (name === 'fs') {
        return {
          resolve: async (path: string) => ({ targetKey: path }),
          // Recovery tests do not exercise the fs watcher; keep its initial
          // scan from racing the paused stale-proof check with a later event.
          watch: () => new Promise<() => Promise<void>>(() => undefined),
        }
      }
      if (name === 'connection') return { fetch: { register: () => () => undefined } }
      if (name === 'tools') {
        return {
          get: (toolName: string) => tools.get(toolName),
          register: (definition: { name: string }) => {
            tools.set(definition.name, definition)
            return () => {
              tools.delete(definition.name)
            }
          },
        }
      }
      if (name === 'delegationRulesStatus') {
        return { workflowOwned: false, specReview: true, taskProgress: true, laneFanout: true }
      }
      if (name === 'goalContinuityStatus') return { automation: false }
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
    let result: unknown
    for (const listener of [...(listeners.get(name) ?? [])]) result = await listener(...args)
    return result
  }
  const dispose = (): void => {
    for (const cleanup of disposers.splice(0).reverse()) cleanup()
    listeners.clear()
  }
  const host = { ctx, agents, listeners, emit, dispose }
  HOSTS.push(host)
  return host
}

async function tempWorkspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-recovered-prepare-'))
  DIRECTORIES.push(directory)
  return directory
}

async function plainWorkspace(): Promise<string> {
  const workspace = await tempWorkspace()
  await writeFile(join(workspace, '.gitignore'), '.dsh/\n', 'utf8')
  const changeDir = join(workspace, 'openspec', 'changes', 'auth')
  await mkdir(join(changeDir, 'specs', 'auth'), { recursive: true })
  await writeFile(join(changeDir, 'proposal.md'), '# Proposal\n', 'utf8')
  await writeFile(join(changeDir, 'design.md'), '# Design\n', 'utf8')
  await writeFile(
    join(changeDir, 'tasks.md'),
    '# Tasks\n\n## 1. Engine\n\n- [x] 1.1 Only task\n',
    'utf8',
  )
  await writeFile(join(changeDir, 'specs', 'auth', 'spec.md'), '# Spec\n', 'utf8')
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: workspace, stdio: 'ignore' })
  }
  git('init')
  git('config', 'user.name', 'recovery')
  git('config', 'user.email', 'recovery@example.test')
  git('add', '-A')
  git('commit', '-m', 'init')
  return workspace
}

function reviewRecordPath(workspace: string): string {
  return join(
    workspace,
    '.dsh',
    'workflows',
    'records',
    'task-review',
    'auth',
    'tasks',
    `${sectionRecordId('1')}.json`,
  )
}

async function writeReviewRecord(
  workspace: string,
  runId: string,
  overrides: { verdict?: string; findings?: Array<Record<string, unknown>> } = {},
): Promise<void> {
  const path = reviewRecordPath(workspace)
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(
    path,
    `${JSON.stringify({
      definition: 'task-review',
      rule: 'task-review',
      change: 'auth',
      phase: 'task',
      scope: 'task',
      taskId: sectionRecordId('1'),
      taskIds: [TASK_ID],
      digest: 'a'.repeat(64),
      verdict: overrides.verdict ?? 'PASS',
      findings: overrides.findings ?? [],
      target: { provider: 'codex-subagent' },
      reviewer: 'codex',
      runId,
      time: '2026-11-28T00:00:00.000Z',
    })}\n`,
    'utf8',
  )
}

async function crashedReview(
  workspace: string,
  options: { interrupted?: boolean } = {},
): Promise<ReturnType<typeof createRun>> {
  const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
  const created = createRun({
    definition: 'task-review',
    trigger: 'fs.change',
    session: CRASHED_SESSION,
    workspace,
    context: {
      name: 'auth',
      taskId: sectionRecordId('1'),
      section: '1',
      sectionTitle: '1. Engine',
      taskIds: [TASK_ID],
    },
    steps: ['review', 'complete-review'],
    now: 1_000,
  })
  const run = options.interrupted ? setRunStatus(created, 'interrupted', 1_100, 'crashed') : created
  await writeRun(workspace, run, auth)
  await writeReviewRecord(workspace, run.id)
  return run
}

async function waitForRun(
  workspace: string,
  runId: string,
  check: (run: { status?: string; steps?: Array<{ id?: string; state?: string }> }) => boolean,
): Promise<void> {
  const deadline = Date.now() + 10_000
  let last = 'missing'
  while (Date.now() < deadline) {
    try {
      last = await readFile(runPath(workspace, runId), 'utf8')
      const parsed = JSON.parse(last) as {
        status?: string
        steps?: Array<{ id?: string; state?: string }>
      }
      if (check(parsed)) return
    } catch {
      // The run may not be written yet; retry until the deadline.
    }
    await sleep(10)
  }
  throw new Error(`run condition not reached: ${last.slice(0, 500)}`)
}

async function waitForReviewDone(workspace: string, runId: string): Promise<void> {
  await waitForRun(
    workspace,
    runId,
    (run) => run.steps?.find((step) => step.id === 'review')?.state === 'done',
  )
}

async function waitForRunStatus(
  workspace: string,
  runId: string,
  check: (status: string) => boolean,
): Promise<void> {
  await waitForRun(workspace, runId, (run) => check(String(run.status)))
}

let previousHome: string | undefined
let previousKey: string | undefined

beforeEach(async () => {
  previousHome = process.env.DSH_HOME
  previousKey = process.env.DSH_WORKFLOWS_HOST_KEY
  const root = await tempWorkspace()
  const home = join(root, 'dsh-home')
  await mkdir(home, { recursive: true })
  process.env.DSH_HOME = home
  process.env.DSH_WORKFLOWS_HOST_KEY = KEY
  reviewReadFaults.gate = undefined
  reviewReadFaults.onPaused = undefined
  reviewReadFaults.paused = false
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

describe('recovered run prepare and publish', { timeout: 60_000 }, () => {
  it('prepares a recovered run outside admission and the run lock', async () => {
    const workspace = await plainWorkspace()
    const run = await crashedReview(workspace, { interrupted: true })
    const host = fakeHost(workspace, [CRASHED_SESSION, 'closing-session'])
    apply(host.ctx as never, {}, {})
    await sleep(150)
    const pause = armReviewReadPause()
    const closing = host.agents.get('closing-session')
    if (closing === undefined) throw new Error('missing closing agent')
    void host.emit('agent/turn-stopping', {
      agent: closing,
      turn: 1,
      signal: new AbortController().signal,
    })
    await pause.paused
    const releaseAdmission = await acquireFileLock(workspace, 'admission', {
      timeoutMs: 1_000,
      pollMs: 5,
    })
    const lockName = `run-${run.id.replace(/[^A-Za-z0-9._-]+/gu, '_')}`
    const releaseRun = await acquireFileLock(workspace, lockName, {
      timeoutMs: 1_000,
      pollMs: 5,
    })
    await releaseRun()
    await releaseAdmission()
    pause.release()
    await waitForReviewDone(workspace, run.id)
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const settled = await readAuthenticatedRun(workspace, run.id, auth)
    expect(settled?.steps.find((step) => step.id === 'review')?.state).toBe('done')
  })

  it('refuses a stale publish when the run moved and succeeds once on the fresh state', async () => {
    const workspace = await plainWorkspace()
    const run = await crashedReview(workspace)
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const firstHost = fakeHost(workspace, [CRASHED_SESSION])
    const pause = armReviewReadPause()
    apply(firstHost.ctx as never, {}, {})
    await pause.paused
    const stored = await readAuthenticatedRun(workspace, run.id, auth)
    if (stored === undefined) throw new Error('missing stored run')
    const moved = setRunStatus(stored, 'running', stored.updatedAt + 1_000)
    await writeRun(workspace, moved, auth)
    pause.release()
    await sleep(500)
    const afterStale = await readAuthenticatedRun(workspace, run.id, auth)
    expect(afterStale?.updatedAt).toBe(moved.updatedAt)
    expect(afterStale?.steps.find((step) => step.id === 'review')?.state).toBe('open')
    firstHost.dispose()

    const persisted: string[] = []
    const secondHost = fakeHost(workspace, [CRASHED_SESSION, 'closing-session'])
    const observers: WorkflowsObservers = {
      runPersisted: (_workspace, persistedRun) => persisted.push(persistedRun.id),
    }
    apply(secondHost.ctx as never, {}, observers)
    await waitForReviewDone(workspace, run.id)
    expect(persisted.filter((id) => id === run.id)).toHaveLength(1)
    const reconciled = await readAuthenticatedRun(workspace, run.id, auth)
    expect(reconciled?.steps.find((step) => step.id === 'review')?.state).toBe('done')

    const closing = secondHost.agents.get('closing-session')
    if (closing === undefined) throw new Error('missing closing agent')
    await secondHost.emit('agent/turn-stopping', {
      agent: closing,
      turn: 1,
      signal: new AbortController().signal,
    })
    await sleep(200)
    expect(persisted.filter((id) => id === run.id)).toHaveLength(1)
    const unchanged = await readAuthenticatedRun(workspace, run.id, auth)
    expect(unchanged?.updatedAt).toBe(reconciled?.updatedAt)
  })

  it('refuses stale record and selection proofs while preparing', async () => {
    const workspace = await plainWorkspace()
    const run = await crashedReview(workspace)
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const firstHost = fakeHost(workspace, [CRASHED_SESSION])
    const pause = armReviewReadPause()
    apply(firstHost.ctx as never, {}, {})
    await pause.paused
    await writeReviewRecord(workspace, run.id, {
      verdict: 'FINDINGS',
      findings: [
        {
          severity: 'P0',
          class: 'state-persistence',
          title: 'a finding',
          evidence: 'the record proves it',
          fix: 'repair it',
        },
      ],
    })
    pause.release()
    await sleep(500)
    const afterRecordChange = await readAuthenticatedRun(workspace, run.id, auth)
    expect(afterRecordChange?.updatedAt).toBe(run.updatedAt)
    expect(afterRecordChange?.steps.find((step) => step.id === 'review')?.state).toBe('open')
    firstHost.dispose()

    const persisted: string[] = []
    const secondHost = fakeHost(workspace, [CRASHED_SESSION])
    apply(
      secondHost.ctx as never,
      {},
      { runPersisted: (_workspace, persistedRun) => persisted.push(persistedRun.id) },
    )
    await waitForRunStatus(workspace, run.id, (status) => status === 'blocked')
    const blocked = await readAuthenticatedRun(workspace, run.id, auth)
    expect(blocked?.steps.find((step) => step.id === 'review')?.state).toBe('blocked')
    expect(persisted.filter((id) => id === run.id)).toHaveLength(1)
    secondHost.dispose()

    const selectionWorkspace = await plainWorkspace()
    const selectionRun = await crashedReview(selectionWorkspace)
    const selectionPause = armReviewReadPause()
    const thirdHost = fakeHost(selectionWorkspace, [CRASHED_SESSION])
    apply(thirdHost.ctx as never, {}, {})
    await selectionPause.paused
    await writeFile(
      join(selectionWorkspace, 'openspec', 'changes', 'auth', 'tasks.md'),
      '# Tasks\n\n## 1. Engine\n\n- [x] 1.1 Only task\n- [ ] 1.2 Later task\n',
      'utf8',
    )
    selectionPause.release()
    await sleep(500)
    const afterSelection = await readAuthenticatedRun(selectionWorkspace, selectionRun.id, auth)
    expect(afterSelection?.updatedAt).toBe(selectionRun.updatedAt)
    expect(afterSelection?.steps.find((step) => step.id === 'review')?.state).toBe('open')
    thirdHost.dispose()

    const fourthHost = fakeHost(selectionWorkspace, [CRASHED_SESSION])
    apply(fourthHost.ctx as never, {}, {})
    await waitForReviewDone(selectionWorkspace, selectionRun.id)
    const reconciled = await readAuthenticatedRun(selectionWorkspace, selectionRun.id, auth)
    expect(reconciled?.steps.find((step) => step.id === 'review')?.state).toBe('done')
  })

  it('reconciles a task-review PASS once and repeated close is a no-op', async () => {
    const workspace = await plainWorkspace()
    const run = await crashedReview(workspace, { interrupted: true })
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const persisted: string[] = []
    const host = fakeHost(workspace, [CRASHED_SESSION, 'closing-session'])
    apply(
      host.ctx as never,
      {},
      { runPersisted: (_workspace, persistedRun) => persisted.push(persistedRun.id) },
    )
    const closing = host.agents.get('closing-session')
    if (closing === undefined) throw new Error('missing closing agent')
    await host.emit('agent/turn-stopping', {
      agent: closing,
      turn: 1,
      signal: new AbortController().signal,
    })
    await waitForReviewDone(workspace, run.id)
    expect(persisted.filter((id) => id === run.id)).toHaveLength(1)
    const reconciled = await readAuthenticatedRun(workspace, run.id, auth)
    expect(reconciled?.status).toBe('running')
    await host.emit('agent/turn-stopping', {
      agent: closing,
      turn: 1,
      signal: new AbortController().signal,
    })
    await sleep(200)
    expect(persisted.filter((id) => id === run.id)).toHaveLength(1)
    const unchanged = await readAuthenticatedRun(workspace, run.id, auth)
    expect(unchanged?.updatedAt).toBe(reconciled?.updatedAt)
  })

  it('commits a conflict clear only for the prepared conflict identity', async () => {
    const workspace = await tempWorkspace()
    const baseHead = 'a'.repeat(40)
    const branchHead = 'b'.repeat(40)
    const movedBranch = 'c'.repeat(40)
    await writeMergeState(workspace, 'auth', {
      version: 1,
      baseRef: 'main',
      baseHead,
      branchHead,
      state: 'review-required',
      conflictAt: { baseHead, branchHead },
    })
    await writeMergeState(workspace, 'auth', {
      version: 1,
      baseRef: 'main',
      baseHead,
      branchHead: movedBranch,
      state: 'review-required',
      conflictAt: { baseHead, branchHead: movedBranch },
    })
    const stale = await commitConflictObligation({
      workspace,
      change: 'auth',
      conflictAt: { baseHead, branchHead },
    })
    expect(stale).toEqual({ cleared: false })
    const stillRequired = await readMergeState(workspace, 'auth')
    if (!stillRequired.ok) throw new Error(stillRequired.reason)
    expect(stillRequired.state).toMatchObject({
      state: 'review-required',
      conflictAt: { baseHead, branchHead: movedBranch },
    })
    expect(mergeStatePath('auth')).toContain('merge.json')
    const fresh = await commitConflictObligation({
      workspace,
      change: 'auth',
      conflictAt: { baseHead, branchHead: movedBranch },
    })
    expect(fresh).toEqual({ cleared: true })
    const cleared = await readMergeState(workspace, 'auth')
    if (!cleared.ok) throw new Error(cleared.reason)
    expect(cleared.state?.state).toBe('ready')
  })
})
