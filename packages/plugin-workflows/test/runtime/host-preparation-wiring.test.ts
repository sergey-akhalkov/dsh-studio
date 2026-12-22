import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { validateDefinition } from '../../src/host/definitions.js'
import { clearWorktreeDigestCache, defaultGit } from '../../src/host/git.js'
import { HostAuth } from '../../src/host/host-auth.js'
import { apply as applyHost, type WorkflowsObservers } from '../../src/host/index.js'
import { definitionsRegistry } from '../../src/host/registry.js'
import {
  ReviewPreparationOrchestrator,
  type ReviewPreparationRequest,
} from '../../src/host/review/dependency-preparation.js'
import {
  HostReviewPreparation,
  type HostReviewPreparationInput,
  invalidateHostReviewPreparation,
  registerHostPreparationInvalidator,
} from '../../src/host/review/host-preparation.js'
import {
  clearPreparedReviewInputs,
  startWorktreeReconciliation,
  worktreeIndexFor,
} from '../../src/host/review/preparation.js'
import { WorktreeIndex } from '../../src/host/review/worktree-index.js'
import { clearReviewSnapshotCache } from '../../src/host/review-snapshot.js'
import { createRun, readAuthenticatedRun, writeRun } from '../../src/host/runs.js'
import { taskIdOf } from '../../src/host/tasks.js'
import {
  type CloseTracker,
  createCloseTracker,
  emitWithCloseRetry,
  withCloseTracker,
} from '../close-state-signal.ts'

const KEY = 'a'.repeat(64)
const TASK_ID = taskIdOf('Task')
const cleanups: Array<() => Promise<void>> = []
const tempDirectories: Array<string> = []

afterEach(async () => {
  vi.restoreAllMocks()
  delete process.env.DSH_WORKFLOWS_HOST_KEY
  clearPreparedReviewInputs()
  clearReviewSnapshotCache()
  clearWorktreeDigestCache()
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup().catch(() => undefined)
  }
  for (const directory of tempDirectories.splice(0)) {
    await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }).catch(
      () => undefined,
    )
  }
})

async function tempDirectory(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix))
  tempDirectories.push(directory)
  return directory
}

async function repository(files: Readonly<Record<string, string>>): Promise<string> {
  const dir = await tempDirectory('workflows-host-prep-')
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
  }
  git('init')
  git('config', 'core.autocrlf', 'false')
  git('config', 'user.name', 'host-preparation-test')
  git('config', 'user.email', 'host-preparation@example.test')
  for (const [path, content] of Object.entries(files)) {
    const absolute = join(dir, path)
    await mkdir(dirname(absolute), { recursive: true })
    await writeFile(absolute, content, 'utf8')
  }
  git('add', '-A')
  git('commit', '-m', 'init')
  return dir
}

function changeFiles(): Record<string, string> {
  return {
    '.gitignore': '.dsh/\n',
    'openspec/changes/auth/proposal.md': '# Proposal\n',
    'openspec/changes/auth/tasks.md': '- [x] 1.1 Task\n',
    'openspec/changes/auth/specs/auth/spec.md': '# Spec\n',
  }
}

function sha256Text(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

async function waitUntil(check: () => boolean | Promise<boolean>, ms = 20_000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((done) => setTimeout(done, 20))
  }
  throw new Error('condition did not settle in time')
}

describe('HostReviewPreparation adapter', () => {
  it('shares one dependency-graph preparation and rechecks each consumer freshness', async () => {
    const workspace = await repository({ 'src/a.ts': 'export const a = 1\n' })
    const adapter = new HostReviewPreparation<{ readonly frozen: string }>()
    const release = registerHostPreparationInvalidator(adapter)
    cleanups.push(async () => release())
    let historyCalls = 0
    let snapshotCalls = 0
    let freshnessCalls = 0
    const base: HostReviewPreparationInput<{ readonly frozen: string }> = {
      workspace,
      scopeId: 'review:task:1',
      inputDigest: 'digest-1',
      reviewScope: 'task:unit-1',
      changeDigest: 'c'.repeat(64),
      worktree: workspace,
      runGit: defaultGit,
      verifyHistory: async () => {
        historyCalls += 1
        return { verified: true, revision: 'rev-1' }
      },
      prepareSnapshotInputs: async () => {
        snapshotCalls += 1
        return { frozen: 'snapshot-1' }
      },
      verifyFreshness: async (captured, prepared) => {
        freshnessCalls += 1
        return (
          captured.inputDigest === prepared.identity.inputDigest && prepared.inputs.completeness
        )
      },
    }
    const [first, second] = await Promise.all([adapter.prepare(base), adapter.prepare(base)])
    expect(historyCalls).toBe(1)
    expect(snapshotCalls).toBe(1)
    expect(freshnessCalls).toBe(2)
    expect(first.history).toEqual({ verified: true, revision: 'rev-1' })
    expect(first.snapshot).toEqual({ frozen: 'snapshot-1' })
    expect(first.inputs.completeness).toBe(true)
    expect(first.inputs.verifiedInputsDigest).toMatch(/^[a-f0-9]{64}$/u)
    expect(first.snapshotKey).toMatch(/^[a-f0-9]{64}$/u)
    expect(second.snapshotKey).toBe(first.snapshotKey)

    await expect(
      adapter.prepare({ ...base, scopeId: 'review:mandatory', mandatoryEvidenceIds: ['missing'] }),
    ).rejects.toThrow('Missing mandatory review input')
  })

  it('cancels obsolete shared preparation when the host invalidates the workspace', async () => {
    const workspace = await repository({ 'src/a.ts': 'export const a = 1\n' })
    const adapter = new HostReviewPreparation<{ readonly frozen: string }>()
    const release = registerHostPreparationInvalidator(adapter)
    cleanups.push(async () => release())
    const started = deferred()
    const gate = deferred()
    const pending = adapter.prepare({
      workspace,
      scopeId: 'review:inflight',
      inputDigest: 'digest-inflight',
      reviewScope: 'task:inflight',
      changeDigest: 'c'.repeat(64),
      worktree: workspace,
      runGit: defaultGit,
      verifyHistory: () => ({ verified: true, revision: 'rev-inflight' }),
      prepareSnapshotInputs: async () => {
        started.resolve()
        await gate.promise
        return { frozen: 'snapshot-inflight' }
      },
      verifyFreshness: () => true,
    })
    await started.promise
    const generation = adapter.generationOf(workspace)
    expect(invalidateHostReviewPreparation(workspace)).toBeUndefined()
    expect(adapter.generationOf(workspace)).toBe(generation + 1)
    expect(adapter.invalidate(workspace)).toBe(false)
    gate.resolve()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(adapter.generationOf(workspace)).toBe(generation + 2)
  })

  it('runs periodic background full reconciliation and stops cleanly', async () => {
    const workspace = await repository({ 'src/a.ts': 'export const a = 1\n' })
    await writeFile(join(workspace, 'src', 'a.ts'), 'export const a = 2\n')
    clearPreparedReviewInputs()
    const index = worktreeIndexFor(workspace, defaultGit)
    await index.refresh()
    expect(index.contentDigests.get('src/a.ts')?.sha256).toBe(sha256Text('export const a = 2\n'))

    const refreshSpy = vi.spyOn(WorktreeIndex.prototype, 'refresh')
    const stop = startWorktreeReconciliation(workspace, defaultGit, { intervalMs: 20 })
    cleanups.push(async () => stop())
    await writeFile(join(workspace, 'src', 'a.ts'), 'export const a = 3\n')
    await waitUntil(
      () => index.contentDigests.get('src/a.ts')?.sha256 === sha256Text('export const a = 3\n'),
    )
    expect(refreshSpy.mock.calls.some((call) => call[0]?.full === true)).toBe(true)

    await stop()
    await writeFile(join(workspace, 'src', 'a.ts'), 'export const a = 4\n')
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 80))
    expect(index.contentDigests.get('src/a.ts')?.sha256).toBe(sha256Text('export const a = 3\n'))
  })

  it('schedules periodic full reconciliation from HostReviewPreparation and clears it on dispose', async () => {
    const workspace = await repository({ 'src/a.ts': 'export const a = 1\n' })
    await writeFile(join(workspace, 'src', 'a.ts'), 'export const a = 2\n')
    clearPreparedReviewInputs()
    const adapter = new HostReviewPreparation<{ readonly frozen: string }>({
      reconcileIntervalMs: 20,
    })
    cleanups.push(async () => adapter.dispose())
    const refreshSpy = vi.spyOn(WorktreeIndex.prototype, 'refresh')
    await adapter.prepare({
      workspace,
      scopeId: 'review:reconcile',
      inputDigest: 'digest-reconcile',
      reviewScope: 'task:reconcile',
      changeDigest: 'c'.repeat(64),
      worktree: workspace,
      runGit: defaultGit,
      verifyHistory: () => ({ verified: true, revision: 'rev-reconcile' }),
      prepareSnapshotInputs: () => ({ frozen: 'snapshot-reconcile' }),
      verifyFreshness: () => true,
    })
    const index = worktreeIndexFor(workspace, defaultGit)
    await waitUntil(() => refreshSpy.mock.calls.some((call) => call[0]?.full === true))
    await writeFile(join(workspace, 'src', 'a.ts'), 'export const a = 3\n')
    await waitUntil(
      () => index.contentDigests.get('src/a.ts')?.sha256 === sha256Text('export const a = 3\n'),
    )

    adapter.dispose()
    await writeFile(join(workspace, 'src', 'a.ts'), 'export const a = 4\n')
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 80))
    expect(index.contentDigests.get('src/a.ts')?.sha256).toBe(sha256Text('export const a = 3\n'))
  })
})

type Listener = (...args: unknown[]) => unknown

interface FakeHost {
  readonly ctx: Record<string, unknown>
  readonly agent: Record<string, unknown>
  readonly activations: string[]
  readonly observers: WorkflowsObservers
  emit(name: string, ...args: unknown[]): Promise<unknown>
}

function fakeHost(workspace: string, options: { readonly autoPass?: boolean } = {}): FakeHost {
  const listeners = new Map<string, Listener[]>()
  const provided = new Map<string, unknown>()
  const activations: string[] = []
  const steers: string[] = []
  const closeTracker: CloseTracker = createCloseTracker()
  const disposers: Array<() => Promise<void> | void> = []
  const agent = {
    id: 'session-1',
    status: 'idle',
    session: { id: 'session-1', header: { origin: 'root' as const, cwd: workspace } },
    ctx: { on: () => () => {} },
    steer: (message: unknown) => {
      const content = (message as { readonly content?: Array<{ readonly text?: string }> }).content
      steers.push(content?.map((block) => block.text ?? '').join('') ?? '')
    },
    inject: () => {},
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
      if (name === 'connection') {
        return { fetch: { register: () => () => {} } }
      }
      if (name === 'subagents') {
        return {
          getProvider: (provider: string) => (provider === 'codex-subagent' ? {} : undefined),
          startActivation: async (spec: { readonly prompt: Array<{ readonly text: string }> }) => {
            const instruction = spec.prompt.map((block) => block.text).join('\n')
            const digest = /- Digest: ([a-f0-9]{64})/u.exec(instruction)?.[1] ?? ''
            activations.push(instruction)
            if (options.autoPass !== true) {
              throw new Error('unexpected reviewer activation')
            }
            return {
              childId: `child-${String(activations.length)}`,
              result: Promise.resolve({
                output: [
                  {
                    type: 'text',
                    text: `\`\`\`json\n${JSON.stringify({ digest, verdict: 'PASS', findings: [] })}\n\`\`\``,
                  },
                ],
                stopReason: 'completed',
              }),
              dispose: async () => undefined,
            }
          },
        }
      }
      if (name === 'systemPrompt') return { context: () => () => {} }
      if (name === 'tools') {
        return {
          get: () => undefined,
          register: () => () => {},
        }
      }
      if (provided.has(name)) return provided.get(name)
      return undefined
    },
    provide(name: string, value: unknown): void {
      provided.set(name, value)
    },
    on(name: string, listener: Listener): () => void {
      const list = listeners.get(name) ?? []
      list.push(listener)
      listeners.set(name, list)
      return () => {}
    },
    effect(callback: () => () => void): () => void {
      const cleanup = callback()
      if (typeof cleanup === 'function') disposers.push(cleanup)
      return () => {}
    },
  }
  cleanups.push(async () => {
    for (const dispose of disposers.splice(0).reverse()) dispose()
  })
  return {
    ctx,
    agent,
    activations,
    observers: withCloseTracker({}, closeTracker),
    emit: async (name: string, ...args: unknown[]): Promise<unknown> => {
      return await emitWithCloseRetry({
        name,
        args,
        dispatch: async () => {
          let result: unknown
          for (const listener of listeners.get(name) ?? []) result = await listener(...args)
          return result
        },
        steers,
        tracker: closeTracker,
        transient: (outcome) => {
          const reason =
            typeof outcome === 'string'
              ? outcome
              : typeof outcome === 'object' && outcome !== null && 'reason' in outcome
                ? String((outcome as { reason?: unknown }).reason ?? '')
                : ''
          return (
            reason.includes('workflows state is being prepared') ||
            reason.includes('run history could not be read completely')
          )
        },
        isPending: (text) => text.includes('workflows state is being prepared'),
      })
    },
  }
}

function taskReviewDefinition(): ReturnType<typeof validateDefinition> {
  return validateDefinition({
    v: 1,
    id: 'native-task-review',
    name: 'Native task review',
    version: 1,
    trigger: { kind: 'turn.stopping', match: {}, mode: 'shadow', dedupe: 'turn' },
    settings: {
      allowModelStart: true,
      risk: 'low',
      gateOwnership: 'own',
      maxBlocks: 3,
      allowIntent: false,
      gate: 'review',
      gateIdentity: 'native-task-review',
    },
    steps: [
      {
        id: 'review',
        title: 'Review the checked task',
        executor: 'review',
        review: { target: 'codex', instruction: 'review-task', scope: 'task' },
        evidence: {
          kind: 'record',
          rule: 'native-task-review',
          change: '{name}',
          scope: 'task',
          task: '{taskId}',
          verdicts: ['PASS', 'ERROR'],
          path: '.dsh/workflows/records/native-task-review/{name}/tasks/{taskId}.json',
        },
        next: 'end',
        blockTurnClose: true,
      },
    ],
  })
}

function writeTick(
  host: FakeHost,
  change: string,
  after = '- [x] 1.1 Task\n',
  callId = `call-write-${change}`,
): Promise<unknown> {
  return host.emit(
    'tools/result',
    {
      agent: host.agent,
      callId,
      name: 'write',
      arguments: { file_path: `openspec/changes/${change}/tasks.md` },
    },
    {
      isError: false,
      value: { before: '- [ ] 1.1 Task\n', after },
      content: [{ type: 'text', text: 'ok' }],
    },
  )
}

describe('host review preparation wiring', () => {
  it('prepares the live native review through the dependency graph with verified history', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await repository(changeFiles())
    const definition = taskReviewDefinition()
    const unregister = definitionsRegistry.register({
      source: 'workflows-test',
      definitions: [definition],
    })
    cleanups.push(async () => unregister())
    const prepareSpy = vi.spyOn(ReviewPreparationOrchestrator.prototype, 'prepare')
    const host = fakeHost(workspace, { autoPass: true })
    applyHost(
      host.ctx as never,
      { reviewers: { codex: { provider: 'codex-subagent' } } },
      host.observers,
    )
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const run = createRun({
      definition: definition.id,
      trigger: 'turn.stopping',
      session: 'session-1',
      workspace,
      context: { name: 'auth', taskId: TASK_ID },
      steps: ['review'],
      now: 1_000,
    })
    await writeRun(workspace, run, auth)
    await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
    await waitUntil(() => prepareSpy.mock.calls.length > 0 && host.activations.length > 0)
    const request = prepareSpy.mock.calls[0]?.[0] as ReviewPreparationRequest<unknown>
    expect(request.identity.workspaceId).toBe(resolve(workspace))
    expect(request.reviewScope).toContain(definition.id)
    expect(request.reviewScope).toContain('auth')
    expect(request.blocks).toBe('close')
    expect(request.worktree).toBe(workspace)
    expect(typeof request.verifyHistory).toBe('function')
    expect(typeof request.prepareSnapshotInputs).toBe('function')
    expect(typeof request.verifyFreshness).toBe('function')
    const history = await request.verifyHistory({
      identity: request.identity,
      signal: new AbortController().signal,
      priority: 3,
    })
    expect(history.verified).toBe(true)
    expect(history.revision?.length).toBeGreaterThan(0)
    const prepared = (await prepareSpy.mock.results[0]?.value) as {
      readonly history: { readonly verified: boolean }
      readonly inputs: { readonly completeness: boolean }
      readonly snapshot: { readonly prepared: { readonly reviewCwd?: string } }
    }
    expect(prepared.history.verified).toBe(true)
    expect(prepared.inputs.completeness).toBe(true)
    expect(prepared.snapshot.prepared.reviewCwd).toBeDefined()
    await waitUntil(async () => {
      const stored = await readAuthenticatedRun(workspace, run.id, auth)
      return stored?.steps.find((step) => step.id === 'review')?.state === 'done'
    })
    expect(host.activations[0]).toContain('Reviewed state: a frozen worktree snapshot')
  })

  it('prewarms only low-priority indexes/history after a task tick and invalidates on edits', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await repository(changeFiles())
    const prewarmSpy = vi.spyOn(ReviewPreparationOrchestrator.prototype, 'prewarm')
    const invalidateSpy = vi.spyOn(ReviewPreparationOrchestrator.prototype, 'invalidate')
    const host = fakeHost(workspace)
    applyHost(host.ctx as never, {}, host.observers)
    // A close ensures the host auth is loaded without creating any review run.
    await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
    await writeTick(host, 'auth')
    await waitUntil(() => prewarmSpy.mock.calls.length > 0)
    const request = prewarmSpy.mock.calls[0]?.[0] as ReviewPreparationRequest<unknown>
    expect(request.blocks).toBeUndefined()
    expect(request.reviewScope).toBe('change:auth')
    const pending = prewarmSpy.mock.results[0]?.value as Promise<void> | undefined
    await pending
    await writeTick(host, 'auth', undefined, 'call-write-after-prewarm')
    expect(invalidateSpy.mock.calls.length).toBeGreaterThan(0)
    expect(host.activations).toEqual([])
    const snapshots = await readdir(join(workspace, '.dsh', 'workflows', 'snapshots')).catch(
      () => [] as string[],
    )
    expect(snapshots).toEqual([])
  })
})
