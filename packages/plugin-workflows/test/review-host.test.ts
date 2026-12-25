import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { acquireFileLock } from '../src/host/admission-lock.ts'
import { type FetchRoute, LIVE_REVIEWS_ROUTE } from '../src/host/api.ts'
import { validateDefinition } from '../src/host/definitions.ts'
import { currentSpecDigest, reviewDigest } from '../src/host/evidence.ts'
import { SOFT_SETTLEMENT } from '../src/host/gates.ts'
import { defaultGit, worktreeDigest } from '../src/host/git.ts'
import { HostAuth } from '../src/host/host-auth.ts'
import { apply as applyHost, type WorkflowsObservers } from '../src/host/index.ts'
import {
  authorizeMerge,
  conflictObligationStatus,
  readMergeState,
  runManagedBaseUpdate,
} from '../src/host/merge-authorization.ts'
import { issueAdoptionReceipt, readReceipt } from '../src/host/receipts.ts'
import { definitionsRegistry } from '../src/host/registry.ts'
import { currentReviewUnitDigests } from '../src/host/review.ts'
import { ReviewScheduler } from '../src/host/review-scheduler.ts'
import { reviewInputTree, scopedReviewTree } from '../src/host/review-snapshot.ts'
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
import { reviewOwnedPaths, sectionRecordId, sectionSelector, taskIdOf } from '../src/host/tasks.ts'
import {
  type CloseTracker,
  createCloseTracker,
  emitWithCloseRetry,
  withCloseTracker,
} from './close-state-signal.ts'
import {
  CountSignal,
  SettlementSignals,
  SignalLog,
  waitForDirectoryEmpty,
  waitForFileContent,
  waitForSignal,
} from './settlement-signal.ts'

const latencyTestHooks = vi.hoisted(() => ({
  definitionsGate: undefined as Promise<void> | undefined,
  onDefinitionsLoad: undefined as (() => void) | undefined,
}))

vi.mock('../src/host/approval-store.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/host/approval-store.ts')>()
  return {
    ...actual,
    loadApprovedDefinitions: async (
      ...args: Parameters<typeof actual.loadApprovedDefinitions>
    ): ReturnType<typeof actual.loadApprovedDefinitions> => {
      latencyTestHooks.onDefinitionsLoad?.()
      if (latencyTestHooks.definitionsGate !== undefined) {
        await latencyTestHooks.definitionsGate
      }
      return actual.loadApprovedDefinitions(...args)
    },
  }
})

const fsFaults = vi.hoisted(() => ({
  pauseRead: undefined as Promise<void> | undefined,
  pauseReadFor: undefined as ((path: string) => boolean) | undefined,
  onReadPaused: undefined as (() => void) | undefined,
  failReadFor: undefined as ((path: string) => boolean) | undefined,
  pauseWrite: undefined as Promise<void> | undefined,
  pauseWriteFor: undefined as ((path: string) => boolean) | undefined,
  onWritePaused: undefined as (() => void) | undefined,
  pauseRename: undefined as Promise<void> | undefined,
  pauseRenameFor: undefined as ((path: string) => boolean) | undefined,
  onRenamePaused: undefined as ((path: string) => void) | undefined,
  pauseStat: undefined as Promise<void> | undefined,
  pauseStatFor: undefined as ((path: string) => boolean) | undefined,
  onStatPaused: undefined as (() => void) | undefined,
  failWriteFor: undefined as ((path: string) => boolean) | undefined,
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  const normalize = (value: unknown): string => String(value).replaceAll('\\', '/')
  return {
    ...actual,
    readFile: (async (...args: Parameters<typeof actual.readFile>) => {
      const target = normalize(args[0])
      if (fsFaults.failReadFor?.(target) === true) {
        throw Object.assign(new Error('simulated run-store read failure'), { code: 'EIO' })
      }
      if (
        fsFaults.pauseRead !== undefined &&
        (fsFaults.pauseReadFor === undefined || fsFaults.pauseReadFor(target))
      ) {
        const wait = fsFaults.pauseRead
        fsFaults.pauseRead = undefined
        fsFaults.onReadPaused?.()
        await wait
      }
      return actual.readFile(...args)
    }) as typeof actual.readFile,
    writeFile: (async (...args: Parameters<typeof actual.writeFile>) => {
      const target = normalize(args[0])
      if (fsFaults.failWriteFor?.(target) === true) {
        throw Object.assign(new Error('simulated run-store write failure'), { code: 'EIO' })
      }
      if (
        fsFaults.pauseWrite !== undefined &&
        (fsFaults.pauseWriteFor === undefined || fsFaults.pauseWriteFor(target))
      ) {
        const wait = fsFaults.pauseWrite
        fsFaults.pauseWrite = undefined
        fsFaults.onWritePaused?.()
        await wait
        if (fsFaults.failWriteFor?.(target) === true) {
          throw Object.assign(new Error('simulated run-store write failure'), { code: 'EIO' })
        }
      }
      return actual.writeFile(...args)
    }) as typeof actual.writeFile,
    rename: (async (...args: Parameters<typeof actual.rename>) => {
      let renamed: void | undefined
      for (let attempt = 0; ; attempt += 1) {
        try {
          renamed = await actual.rename(...args)
          break
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code
          if ((code !== 'EPERM' && code !== 'EBUSY') || attempt >= 20) throw error
          await new Promise((resolve) => setTimeout(resolve, 25))
        }
      }
      const target = normalize(args[1])
      if (
        fsFaults.pauseRename !== undefined &&
        (fsFaults.pauseRenameFor === undefined || fsFaults.pauseRenameFor(target))
      ) {
        const wait = fsFaults.pauseRename
        fsFaults.pauseRename = undefined
        fsFaults.onRenamePaused?.(target)
        await wait
      }
      return renamed
    }) as typeof actual.rename,
    stat: (async (...args: Parameters<typeof actual.stat>) => {
      const target = normalize(args[0])
      if (
        fsFaults.pauseStat !== undefined &&
        (fsFaults.pauseStatFor === undefined || fsFaults.pauseStatFor(target))
      ) {
        const wait = fsFaults.pauseStat
        fsFaults.pauseStat = undefined
        fsFaults.onStatPaused?.()
        await wait
      }
      return actual.stat(...args)
    }) as typeof actual.stat,
  }
})

const HOST_SIGNALS = new WeakMap<object, SettlementSignals>()
const HOST_CLOSE_TRACKERS = new WeakMap<object, CloseTracker>()

async function waitUntilBounded(
  check: () => boolean | Promise<boolean>,
  ms = 8_000,
): Promise<boolean> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await check()) return true
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return await check()
}

interface MutationReceipt {
  readonly ok: boolean
  readonly requestId: string
  readonly operation: 'start' | 'resume' | 'cancel'
  readonly status: 'submitted' | 'accepted' | 'cancelled' | 'failed'
  readonly durable: boolean
  readonly phase: string
  readonly runId?: string
  readonly stepId?: string
  readonly reason?: string
}

interface AcceptedMutationReceipt extends MutationReceipt {
  readonly status: 'accepted'
  readonly durable: true
  readonly runId: string
}

interface MutationReceiptsService {
  receipt(
    scope: { readonly workspace: string; readonly session: string },
    requestId: string,
  ): MutationReceipt | undefined
}

const PENDING_PREPARATION = 'workflows state is being prepared'

function transientOutcome(outcome: unknown): boolean {
  const reason =
    typeof outcome === 'object' && outcome !== null && 'reason' in outcome
      ? String((outcome as { reason?: unknown }).reason ?? '')
      : typeof outcome === 'string'
        ? outcome
        : ''
  return (
    reason.includes(PENDING_PREPARATION) ||
    reason.includes('run history could not be read completely')
  )
}

/** Prepared decisions are computed in the background; retry a transient probe. */
async function emitPrepared(
  name: string,
  args: readonly unknown[],
  dispatch: () => Promise<unknown>,
  steers: string[],
  tracker: CloseTracker,
): Promise<unknown> {
  return await emitWithCloseRetry({
    name,
    args,
    dispatch,
    steers,
    tracker,
    transient: transientOutcome,
    isPending: (text) => text.includes(PENDING_PREPARATION),
  })
}

async function writeTaskApproval(workspace: string, taskId: string, minute = '01'): Promise<void> {
  const reviews = join(workspace, 'openspec', 'changes', 'auth', 'reviews')
  await mkdir(reviews, { recursive: true })
  await writeFile(
    join(reviews, `${taskId}.json`),
    `${JSON.stringify({
      rule: 'task-review',
      change: 'auth',
      scope: 'task',
      taskId,
      digest: 'a'.repeat(64),
      verdict: 'PASS',
      findings: [],
      target: { provider: 'codex-subagent' },
      time: `2026-11-19T09:${minute}:00.000Z`,
    })}\n`,
    'utf8',
  )
}

async function seedWaitingCompletion(
  workspace: string,
  definition: ReturnType<typeof validateDefinition>,
  session = 'session-1',
): Promise<WorkflowRun> {
  const firstTask = taskIdOf('Task')
  const secondTask = taskIdOf('Second task')
  const run = createRun({
    definition: { id: definition.id, name: definition.name, version: definition.version },
    trigger: 'turn.stopping',
    session,
    workspace,
    context: {
      name: 'auth',
      section: '1',
      sectionTitle: '1. Engine (lane 1, owns `src/**`)',
      taskId: sectionRecordId('1'),
      taskIds: [firstTask, secondTask],
    },
    steps: ['review', 'complete-review'],
    now: Date.now(),
  })
  const seeded = settleStep(run, 'review', 'done', { at: Date.now() })
  await writeRun(workspace, seeded, HostAuth.fromKey(Buffer.from(KEY, 'hex')))
  return seeded
}

function apply(
  ctx: never,
  config: Parameters<typeof applyHost>[1] = {},
  observers?: WorkflowsObservers,
): void {
  const base = observers ?? HOST_SIGNALS.get(ctx as unknown as object)?.observers ?? {}
  const tracker = HOST_CLOSE_TRACKERS.get(ctx as unknown as object)
  applyHost(ctx, config, tracker === undefined ? base : withCloseTracker(base, tracker))
}

/**
 * Host-level regression for the native review executor: a frozen task snapshot
 * whose copied tasks.md no longer carries the selected task checked starts no
 * reviewer and releases the snapshot and its lease.
 */

type Listener = (...args: unknown[]) => unknown

const KEY = 'a'.repeat(64)
const SNAPSHOTS = join('.dsh', 'workflows', 'snapshots')
const TASK_ID = taskIdOf('Task')

const TEMP_DIRECTORIES: string[] = []
/** Plugin effects registered through the inline fake contexts, disposed per test. */
const EFFECT_CLEANUPS: Array<() => void> = []
/** Per-test custom definitions; a runner timeout must not leave them installed. */
const DEFINITION_CLEANUPS: Array<() => void> = []

function registerTestDefinition(
  contribution: Parameters<typeof definitionsRegistry.register>[0],
): () => void {
  const unregister = definitionsRegistry.register(contribution)
  DEFINITION_CLEANUPS.push(unregister)
  return unregister
}

/** Run an effect's callback and keep its cleanup for the afterEach pass. */
function collectEffect(callback: () => () => void): () => void {
  const cleanup = callback()
  if (typeof cleanup === 'function') EFFECT_CLEANUPS.push(cleanup)
  return () => {}
}

/** A Windows temp directory can still hold a just-finished child's handle. */
function isWindowsBusy(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  return code === 'EBUSY' || code === 'ENOTEMPTY' || code === 'EPERM'
}

afterEach(async () => {
  delete process.env.DSH_WORKFLOWS_HOST_KEY
  fsFaults.pauseRead = undefined
  fsFaults.pauseReadFor = undefined
  fsFaults.onReadPaused = undefined
  fsFaults.failReadFor = undefined
  fsFaults.pauseWrite = undefined
  fsFaults.pauseWriteFor = undefined
  fsFaults.onWritePaused = undefined
  fsFaults.pauseRename = undefined
  fsFaults.pauseRenameFor = undefined
  fsFaults.onRenamePaused = undefined
  fsFaults.pauseStat = undefined
  fsFaults.pauseStatFor = undefined
  fsFaults.onStatPaused = undefined
  fsFaults.failWriteFor = undefined
  for (const cleanup of DEFINITION_CLEANUPS.splice(0)) cleanup()
  for (let index = EFFECT_CLEANUPS.length - 1; index >= 0; index -= 1) {
    try {
      EFFECT_CLEANUPS[index]?.()
    } catch {
      // The case is over; a cleanup error must not fail it.
    }
  }
  EFFECT_CLEANUPS.length = 0
  await Promise.all(
    TEMP_DIRECTORIES.splice(0).map(async (directory) => {
      try {
        await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
      } catch (error) {
        // A just-finished child can hold a handle on Windows; a leaked temp
        // directory must not turn a passing case into a suite failure.
        if (!isWindowsBusy(error)) throw error
      }
    }),
  )
})

async function tempWorkspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-review-host-'))
  TEMP_DIRECTORIES.push(directory)
  return directory
}

/** Template roots outlive every case; the per-test cleanup must not remove them. */
const TEMPLATE_DIRECTORIES: string[] = []

afterAll(async () => {
  for (const directory of TEMPLATE_DIRECTORIES.splice(0)) {
    await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }).catch(
      () => undefined,
    )
  }
})

const templates = new Map<string, Promise<string>>()

/** Build one committed fixture per shape; every case copies it instead of reinitializing git. */
function templateWorkspace(shape: 'change' | 'section'): Promise<string> {
  const cached = templates.get(shape)
  if (cached !== undefined) return cached
  const built = (async () => {
    const parent = await mkdtemp(join(tmpdir(), 'workflows-review-host-template-'))
    TEMPLATE_DIRECTORIES.push(parent)
    const workspace = join(parent, 'repo')
    await mkdir(workspace, { recursive: true })
    await writeFile(join(workspace, '.gitignore'), '.dsh/\n', 'utf8')
    const changeDir = join(workspace, 'openspec', 'changes', 'auth')
    await mkdir(changeDir, { recursive: true })
    if (shape === 'change') {
      await writeFile(join(changeDir, 'proposal.md'), '# Proposal\n', 'utf8')
      await writeFile(join(changeDir, 'tasks.md'), '- [ ] 1.1 Task\n', 'utf8')
      await mkdir(join(changeDir, 'specs', 'auth'), { recursive: true })
      await writeFile(join(changeDir, 'specs', 'auth', 'spec.md'), '# Spec\n', 'utf8')
    } else {
      await writeFile(
        join(changeDir, 'tasks.md'),
        `# Tasks\n\n## ${SECTION.title}\n\n${SECTION_TASKS.map((text, index) => `- [x] 1.${String(index + 1)} ${text}`).join('\n')}\n`,
        'utf8',
      )
    }
    const git = (...args: string[]): void => {
      execFileSync('git', args, { cwd: workspace, stdio: 'ignore' })
    }
    git('init')
    git('config', 'user.name', 'review-host')
    git('config', 'user.email', 'review-host@example.test')
    git('add', '-A')
    git('commit', '-m', 'init')
    return workspace
  })().catch((error: unknown) => {
    // A transient setup failure must not poison the retry and every later case.
    templates.delete(shape)
    throw error
  })
  templates.set(shape, built)
  return built
}

/** A git-backed change whose only task is present but unchecked in the snapshot. */
async function gitWorkspace(): Promise<string> {
  const workspace = await tempWorkspace()
  await cp(await templateWorkspace('change'), workspace, {
    recursive: true,
    preserveTimestamps: true,
  })
  return workspace
}

function reviewDefinition(): ReturnType<typeof validateDefinition> {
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

/** The task review plus the owned completion-coverage step. */
function completionDefinition(): ReturnType<typeof validateDefinition> {
  const raw = JSON.parse(JSON.stringify(reviewDefinition())) as {
    settings: Record<string, unknown>
    steps: Array<Record<string, unknown>>
  }
  // The completion coverage check binds every checked task to the shipped
  // task-review rule; the definition keeps its own id for the record store.
  raw.settings.gateIdentity = 'task-review'
  const reviewStep = raw.steps[0]!
  reviewStep.next = 'complete-review'
  const evidence = reviewStep.evidence as Record<string, unknown>
  evidence.rule = 'task-review'
  raw.steps.push({
    id: 'complete-review',
    title: 'Confirm the completion coverage',
    executor: 'main',
    prompt: 'Confirm the portable task-review PASS coverage for every checked task.',
    evidence: { kind: 'check', source: 'task-review-coverage' },
    next: 'end',
    blockTurnClose: true,
  })
  return validateDefinition(raw)
}

/** A whole-scope review definition that settles a stored FINDINGS/PASS round. */
// The review phase names the stable unit key, so a harness test picks a phase
// no shipped definition uses instead of sharing the built-in spec-review unit.
function settlementDefinition(phase = 'spec'): ReturnType<typeof validateDefinition> {
  return validateDefinition({
    v: 1,
    id: 'settle-spec-review',
    name: 'Settle spec review',
    version: 1,
    trigger: { kind: 'turn.stopping', match: {}, mode: 'shadow', dedupe: 'turn' },
    settings: {
      allowModelStart: true,
      risk: 'low',
      gateOwnership: 'own',
      maxBlocks: 3,
      allowIntent: false,
      gate: 'review',
      gateIdentity: 'settle-spec-review',
    },
    steps: [
      {
        id: 'review',
        title: 'Review the whole change spec',
        executor: 'review',
        review: { target: 'codex', instruction: 'review-spec', scope: 'whole', phase },
        evidence: {
          kind: 'record',
          rule: 'settle-spec-review',
          change: '{name}',
          phase,
          scope: 'whole',
          verdicts: ['PASS', 'ERROR'],
          digest: 'current',
          path: `.dsh/workflows/records/settle-spec-review/{name}/${phase}.json`,
        },
        next: 'end',
        blockTurnClose: true,
      },
    ],
  })
}

interface DelayedReviewHost {
  readonly ctx: Record<string, unknown>
  readonly agent: Record<string, unknown>
  /** The digest echoed by each started reviewer's prompt. */
  readonly digests: string[]
  /** Release one pending reviewer activation. */
  readonly releases: Array<() => void>
  /** The steer texts the host sent to the session-1 agent. */
  readonly steers: string[]
  /** The model tool definitions the host registered (the `workflows` tool). */
  readonly toolDefinitions: Array<Record<string, unknown>>
  /** The Fetch routes the host registered (the live review feed included). */
  readonly routes: FetchRoute[]
  /** The directory watches the change watcher attached, so a test can fire one. */
  readonly watchTriggers: Array<{
    readonly target: string
    readonly changed: (error?: Error) => void
  }>
  /** Resolves when a released activation is disposed, i.e. teardown is confirmed. */
  readonly disposed: Promise<void>
  /** The host's recording observer journal. */
  readonly signals: SettlementSignals
  /** Registered directory watches, in registration order. */
  readonly watches: SignalLog<{ readonly target: string }>
  /** Wait until `count` pending reviewers have activated. */
  waitForActivation(count: number): Promise<void>
  /** Wait until `count` reviewer teardowns were confirmed. */
  waitForDisposed(count: number): Promise<void>
  /** Latest receipt for a tool mutation queued in this host. */
  mutationReceipt(requestId: string): MutationReceipt | undefined
  emit(name: string, ...args: unknown[]): Promise<unknown>
}

/** A fake host whose reviewer activations stay pending until each is released. */
function delayedReviewHost(
  workspace: string,
  verdict: 'PASS' | 'FINDINGS' | 'CYBER_POLICY',
  findings: ReadonlyArray<Record<string, unknown>> = verdict === 'FINDINGS'
    ? [
        {
          severity: 'P0',
          class: 'state-persistence',
          title: 'late verdict',
          evidence: 'the review ran after the settlement',
          fix: 'fence the queued reviewer',
        },
      ]
    : [],
  options: {
    /**
     * Shipped definitions another test asserts on directly stay delayed; the
     * regression tests below settle them inline so their releases and digests
     * count only the unit under test.
     */
    readonly autoPassLabels?: readonly string[]
    /** A controlled delay between the tool request and its Host admission. */
    readonly askDelayMs?: number
    /** Called when a high-risk confirmation begins asking. */
    readonly onAskStart?: () => void
  } = {},
): DelayedReviewHost {
  const listeners = new Map<string, Listener[]>()
  const provided = new Map<string, unknown>()
  const digests: string[] = []
  const releases: Array<() => void> = []
  const steers: string[] = []
  const toolDefinitions: Array<Record<string, unknown>> = []
  const routes: FetchRoute[] = []
  const watchTriggers: Array<{ target: string; changed: (error?: Error) => void }> = []
  const signals = new SettlementSignals()
  const closeTracker = createCloseTracker()
  const watchLog = new SignalLog<{ readonly target: string }>()
  const activations = new CountSignal()
  const disposals = new CountSignal()
  let confirmDispose: (() => void) | undefined
  const disposed = new Promise<void>((resolve) => {
    confirmDispose = resolve
  })
  const agent = {
    id: 'session-1',
    session: { id: 'session-1', header: { origin: 'root' } },
    ctx: { on: () => () => {} },
    steer: (message: unknown) => {
      const content = (message as { content?: Array<{ text?: string }> }).content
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
          watch: async (target: { targetKey?: string }, changed: (error?: Error) => void) => {
            const entry = { target: target.targetKey ?? '', changed }
            watchTriggers.push(entry)
            watchLog.push({ target: entry.target })
            return async () => {}
          },
        }
      }
      if (name === 'connection') {
        return {
          fetch: {
            register: (route: FetchRoute) => {
              routes.push(route)
              return () => {}
            },
          },
        }
      }
      if (name === 'userQuestions') {
        return {
          ask: async (request: { questions: ReadonlyArray<{ id: string }> }) => {
            options.onAskStart?.()
            if (options.askDelayMs !== undefined) {
              await new Promise((resolve) => setTimeout(resolve, options.askDelayMs))
            }
            return {
              answers: request.questions.map((question) => ({
                id: question.id,
                selected: ['yes'],
              })),
            }
          },
        }
      }
      if (name === 'subagents') {
        return {
          getProvider: (provider: string) => (provider === 'codex-subagent' ? {} : undefined),
          startActivation: async (spec: { prompt: { text: string }[]; label?: string }) => {
            const instruction = spec.prompt.map((block) => block.text).join('\n')
            const digest = /- Digest: ([a-f0-9]{64})/u.exec(instruction)?.[1] ?? ''
            const focused = /^## Previous findings$/mu.test(instruction)
            const previous = focused
              ? [...instruction.matchAll(/^- (f\d+) \[/gmu)].map((match) => ({
                  id: match[1] as string,
                  status: 'closed',
                }))
              : undefined
            const focusedFields = previous === undefined ? {} : { previous }
            if (options.autoPassLabels?.includes(String(spec.label)) === true) {
              // An unrelated shipped review unit settles inline: it must not
              // add a release or digest to this test's own settlement counts.
              return {
                childId: 'child-auto',
                result: Promise.resolve({
                  output: [
                    {
                      type: 'text',
                      text: `\`\`\`json\n${JSON.stringify({ digest, verdict: 'PASS', findings: [], conformance: [], ...focusedFields })}\n\`\`\``,
                    },
                  ],
                  stopReason: 'completed',
                }),
                dispose: async () => undefined,
              }
            }
            digests.push(digest)
            activations.increment()
            if (verdict === 'CYBER_POLICY') {
              return {
                childId: `child-${String(digests.length)}`,
                result: Promise.resolve({
                  output: [],
                  stopReason: 'error',
                  diagnostic: 'Subagent failure (code: CYBER_POLICY)',
                }),
                dispose: async () => {
                  confirmDispose?.()
                  disposals.increment()
                },
              }
            }
            const pending = new Promise<void>((resolve) => {
              releases.push(resolve)
            })
            return {
              childId: `child-${digests.length}`,
              result: pending.then(() => ({
                output: [
                  {
                    type: 'text',
                    text: `\`\`\`json\n${JSON.stringify({ digest, verdict, findings, conformance: [], ...focusedFields })}\n\`\`\``,
                  },
                ],
                stopReason: 'completed',
              })),
              dispose: async () => {
                confirmDispose?.()
                disposals.increment()
              },
            }
          },
        }
      }
      if (name === 'systemPrompt') return { context: () => () => {} }
      if (name === 'tools') {
        return {
          get: (toolName: string) =>
            toolName === 'work_checkpoint' ? { name: 'work_checkpoint' } : undefined,
          register: (definition: unknown) => {
            toolDefinitions.push(definition as Record<string, unknown>)
            return () => {}
          },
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
    effect: collectEffect,
  }
  const emit = async (name: string, ...args: unknown[]): Promise<unknown> => {
    return await emitPrepared(
      name,
      args,
      async () => {
        let result: unknown
        for (const listener of listeners.get(name) ?? []) result = await listener(...args)
        return result
      },
      steers,
      closeTracker,
    )
  }
  HOST_SIGNALS.set(ctx, signals)
  HOST_CLOSE_TRACKERS.set(ctx, closeTracker)
  return {
    ctx,
    agent,
    digests,
    releases,
    steers,
    toolDefinitions,
    routes,
    watchTriggers,
    disposed,
    signals,
    watches: watchLog,
    waitForActivation: (count: number) => activations.waitFor(count),
    waitForDisposed: (count: number) => disposals.waitFor(count),
    mutationReceipt: (requestId: string) => {
      const service = provided.get('workflowsMutationReceipts') as
        | MutationReceiptsService
        | undefined
      return service?.receipt({ workspace, session: 'session-1' }, requestId)
    },
    emit,
  }
}

function parseSubmittedReceipt(result: { readonly text?: string } | undefined): MutationReceipt {
  const receipt = JSON.parse(result?.text ?? '') as MutationReceipt
  expect(receipt).toMatchObject({ ok: true, status: 'submitted', durable: false, phase: 'queued' })
  return receipt
}

async function waitForSettledMutation(
  host: DelayedReviewHost,
  requestId: string,
): Promise<MutationReceipt> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const current = host.mutationReceipt(requestId)
    if (current !== undefined && current.status !== 'submitted') return current
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(
    `the request ${requestId} did not settle: ${JSON.stringify(host.mutationReceipt(requestId))}`,
  )
}

async function settleMutation(
  host: DelayedReviewHost,
  call: Promise<{ readonly text?: string }>,
): Promise<MutationReceipt> {
  const submitted = parseSubmittedReceipt(await call)
  return await waitForSettledMutation(host, submitted.requestId)
}

async function acceptMutation(
  host: DelayedReviewHost,
  call: Promise<{ readonly text?: string }>,
): Promise<AcceptedMutationReceipt> {
  const receipt = await settleMutation(host, call)
  if (receipt.status !== 'accepted' || receipt.runId === undefined) {
    throw new Error(
      `the ${receipt.operation} request ${receipt.requestId} was not admitted: ${JSON.stringify(receipt)}`,
    )
  }
  return receipt as AcceptedMutationReceipt
}

/**
 * The close only evaluates a run whose change is recorded for the session, so a fixture that
 * writes the run directly must record that involvement too; otherwise no refusal is delivered.
 */
async function recordInvolvement(
  workspace: string,
  session: string,
  change: string,
): Promise<void> {
  const directory = join(workspace, '.dsh', 'workflows', 'involvement')
  await mkdir(directory, { recursive: true })
  await writeFile(
    join(directory, `${session}.json`),
    `${JSON.stringify({ changes: [change], at: Date.now() }, null, 2)}\n`,
    'utf8',
  )
}

/** A complete change whose one lane owns `src/**`, with a tracked code file. */
async function ownedWorkspace(): Promise<string> {
  const workspace = await gitWorkspace()
  await writeFile(
    join(workspace, 'openspec/changes/auth/tasks.md'),
    '# Tasks\n\n## 1. Engine (lane 1, owns `src/**`)\n\n- [x] 1.1 Task\n',
    'utf8',
  )
  await mkdir(join(workspace, 'src'), { recursive: true })
  await writeFile(join(workspace, 'src', 'engine.ts'), 'export const engine = 1\n', 'utf8')
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: workspace, stdio: 'ignore' })
  }
  git('add', '-A')
  git('commit', '-m', 'owned lane')
  return workspace
}

/** The full reviewed tree digest a whole-worktree review at the current tree would record. */
async function currentFullWholeDigest(workspace: string): Promise<string> {
  const specDigest = await currentSpecDigest(workspace, 'auth')
  if (specDigest === undefined) throw new Error('the change digest is missing')
  const tree = await reviewInputTree(
    workspace,
    { dir: join(workspace, 'openspec', 'changes', 'auth') },
    defaultGit,
    AbortSignal.timeout(30_000),
  )
  return reviewDigest({ scope: 'whole', specDigest, tree })
}

/** The gate's scoped worktree digest: the identity an integration row binds. */
async function currentScopedWholeDigest(workspace: string): Promise<string> {
  const specDigest = await currentSpecDigest(workspace, 'auth')
  if (specDigest === undefined) throw new Error('the change digest is missing')
  const changeDir = join(workspace, 'openspec', 'changes', 'auth')
  const plan = await readFile(join(changeDir, 'tasks.md'), 'utf8')
  const owned = reviewOwnedPaths(plan, {})
  const tree = await scopedReviewTree(
    workspace,
    changeDir,
    owned,
    defaultGit,
    AbortSignal.timeout(30_000),
  )
  if (tree === undefined) throw new Error('the scoped review tree is missing')
  return reviewDigest({ scope: 'whole', specDigest, tree })
}

/** A current whole-scope PASS record at the given bindings. */
async function seedWholePass(
  workspace: string,
  definition: 'spec-review' | 'integration-review',
  phase: 'spec' | 'integration',
  digest: string,
  scopeDigest?: string,
): Promise<void> {
  const directory = join(workspace, '.dsh', 'workflows', 'records', definition, 'auth')
  await mkdir(directory, { recursive: true })
  await writeFile(
    join(directory, `${phase}.json`),
    `${JSON.stringify({
      definition,
      rule: definition,
      change: 'auth',
      phase,
      scope: 'whole',
      digest,
      ...(scopeDigest === undefined ? {} : { scopeDigest }),
      verdict: 'PASS',
      findings: [],
      target: { provider: 'codex-subagent' },
      time: '2026-01-01T00:00:00.000Z',
    })}\n`,
    'utf8',
  )
}

/** The portable task approval and current whole-spec PASS an integration start needs. */
async function seedIntegrationReadiness(workspace: string): Promise<void> {
  const specDigest = await currentSpecDigest(workspace, 'auth')
  if (specDigest === undefined) throw new Error('the change digest is missing')
  await seedWholePass(workspace, 'spec-review', 'spec', specDigest)
  const reviews = join(workspace, 'openspec', 'changes', 'auth', 'reviews')
  await mkdir(reviews, { recursive: true })
  await writeFile(
    join(reviews, `${TASK_ID}.json`),
    `${JSON.stringify({
      rule: 'task-review',
      change: 'auth',
      scope: 'task',
      taskId: TASK_ID,
      digest: 'c'.repeat(64),
      verdict: 'PASS',
      findings: [],
      target: { provider: 'codex-subagent' },
      time: '2026-01-01T00:00:00.000Z',
    })}\n`,
    'utf8',
  )
  execFileSync('git', ['add', '-A'], { cwd: workspace, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'seed integration readiness'], {
    cwd: workspace,
    stdio: 'ignore',
  })
}

describe('native review host admission', { timeout: 300_000 }, () => {
  it('starts no reviewer for an unchecked frozen task and removes its snapshot lease', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const definition = reviewDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const listeners = new Map<string, Listener[]>()
    let activationCalls = 0
    const steers: string[] = []
    const agent = {
      id: 'session-1',
      session: { id: 'session-1', header: { origin: 'root' } },
      ctx: { on: () => () => {} },
      steer: (message: unknown) => {
        const content = (message as { content?: Array<{ text?: string }> }).content
        steers.push(content?.map((block) => block.text ?? '').join('') ?? '')
      },
      inject: () => {},
    }
    const add = (name: string, listener: Listener): void => {
      const list = listeners.get(name) ?? []
      list.push(listener)
      listeners.set(name, list)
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
          return {
            fetch: {
              register: () => () => {},
            },
          }
        }
        if (name === 'subagents') {
          return {
            getProvider: (provider: string) => (provider === 'codex-subagent' ? {} : undefined),
            startActivation: async () => {
              activationCalls += 1
              throw new Error('an unchecked frozen task must not start a reviewer')
            },
          }
        }
        if (name === 'systemPrompt') return { context: () => () => {} }
        return undefined
      },
      provide: () => {},
      on(name: string, listener: Listener): () => void {
        add(name, listener)
        return () => {}
      },
      effect: collectEffect,
    }
    const closeTracker = createCloseTracker()
    HOST_CLOSE_TRACKERS.set(ctx, closeTracker)
    const emit = async (name: string, ...args: unknown[]): Promise<unknown> => {
      return await emitPrepared(
        name,
        args,
        async () => {
          let result: unknown
          for (const listener of listeners.get(name) ?? []) result = await listener(...args)
          return result
        },
        steers,
        closeTracker,
      )
    }
    try {
      apply(ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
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
      await emit('agent/turn-stopping', { agent, turn: 1 })
      const settled = await readAuthenticatedRun(workspace, run.id, auth)
      expect(settled?.steps[0]?.state).toBe('failed')
      expect(settled?.steps[0]?.reason).toContain('changed or became unchecked')
      // The rejected frozen task starts no reviewer.
      expect(activationCalls).toBe(0)
      // Its checkout and lease are gone, not left renewing.
      const snapshots = await readdir(join(workspace, SNAPSHOTS)).catch(() => [] as string[])
      expect(snapshots).toEqual([])
    } finally {
      unregister()
    }
  })

  it('retains an unavailable reviewer ERROR once in both feed forms', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    await writeFile(join(workspace, 'openspec/changes/auth/tasks.md'), '- [x] 1.1 Task\n', 'utf8')
    const definition = reviewDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const listeners = new Map<string, Listener[]>()
    const routes: FetchRoute[] = []
    const steers: string[] = []
    const agent = {
      id: 'session-1',
      session: { id: 'session-1', header: { origin: 'root' } },
      ctx: { on: () => () => {} },
      steer: (message: unknown) => {
        const content = (message as { content?: Array<{ text?: string }> }).content
        steers.push(content?.map((block) => block.text ?? '').join('') ?? '')
      },
      inject: () => {},
    }
    const add = (name: string, listener: Listener): void => {
      const list = listeners.get(name) ?? []
      list.push(listener)
      listeners.set(name, list)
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
          return {
            fetch: {
              register: (route: FetchRoute) => {
                routes.push(route)
                return () => {}
              },
            },
          }
        }
        if (name === 'subagents') {
          return {
            getProvider: () => undefined,
            startActivation: async () => {
              throw new Error('an unavailable target must not start a reviewer')
            },
          }
        }
        if (name === 'systemPrompt') return { context: () => () => {} }
        return undefined
      },
      provide: () => {},
      on(name: string, listener: Listener): () => void {
        add(name, listener)
        return () => {}
      },
      effect: collectEffect,
    }
    const closeTracker = createCloseTracker()
    HOST_CLOSE_TRACKERS.set(ctx, closeTracker)
    const emit = async (name: string, ...args: unknown[]): Promise<unknown> => {
      return await emitPrepared(
        name,
        args,
        async () => {
          let result: unknown
          for (const listener of listeners.get(name) ?? []) result = await listener(...args)
          return result
        },
        steers,
        closeTracker,
      )
    }
    try {
      apply(ctx as never, { reviewers: { codex: { provider: 'missing-provider' } } })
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
      await emit('agent/turn-stopping', { agent, turn: 1 })
      const settledRun = await readAuthenticatedRun(workspace, run.id, auth)
      expect(settledRun?.steps[0]?.state).toBe('failed')
      const route = routes.find((entry) => entry.path === LIVE_REVIEWS_ROUTE)
      if (route === undefined) throw new Error('the live review route is missing')
      for (const query of ['session=session-1', 'sessions=session-1']) {
        const response = await route.fetch(
          new Request(`http://localhost${LIVE_REVIEWS_ROUTE}?${query}`),
        )
        const body = (await response.json()) as {
          settled: Array<{
            runId?: string
            verdict?: string
            title?: string
            prompt?: string
          }>
        }
        expect(body.settled).toHaveLength(1)
        expect(body.settled[0]).toMatchObject({
          runId: run.id,
          verdict: 'ERROR',
          title: 'Native task review',
        })
        expect(body.settled[0]).not.toHaveProperty('prompt')
      }
    } finally {
      unregister()
    }
  }, 300_000)

  it('admits whole-scope phases separately through the host', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const definitions = ['spec', 'integration'].map((phase) =>
      validateDefinition({
        v: 1,
        id: `phase-${phase}`,
        name: `Phase ${phase}`,
        version: 1,
        trigger: { kind: 'turn.stopping', match: {}, mode: 'shadow', dedupe: 'turn' },
        settings: {
          allowModelStart: true,
          risk: 'low',
          gateOwnership: 'own',
          maxBlocks: 3,
          allowIntent: false,
          gate: 'review',
          gateIdentity: 'phase-review',
        },
        steps: [
          {
            id: 'review',
            title: 'Whole review',
            executor: 'review',
            review: {
              target: 'codex',
              instruction: phase === 'spec' ? 'review-spec' : 'review-integration',
              scope: 'whole',
              phase,
            },
            evidence: {
              kind: 'record',
              rule: 'phase-review',
              change: '{name}',
              scope: 'whole',
              verdicts: ['PASS', 'ERROR'],
              digest: 'current',
              path: `.dsh/workflows/records/phase-${phase}/{name}/${phase}.json`,
            },
            next: 'end',
            blockTurnClose: true,
          },
        ],
      }),
    )
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions,
    })
    const host = delayedReviewHost(workspace, 'PASS')
    const { emit, agent } = host
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      for (const definition of definitions) {
        const run = createRun({
          definition: definition.id,
          trigger: 'turn.stopping',
          session: 'session-1',
          workspace,
          context: { name: 'auth' },
          steps: ['review'],
          now: 1_000,
        })
        await writeRun(workspace, run, auth)
      }
      await emit('agent/turn-stopping', { agent, turn: 1 })
      // Both admissions must start before either result arrives; with the host
      // phase omitted the second dedupes and only one activation starts.
      await host.waitForActivation(2)
      expect(host.releases).toHaveLength(2)
      for (const release of host.releases) release()
      await host.signals.waitForReview(
        (status) =>
          status.workspace === workspace &&
          status.recordPath !== undefined &&
          definitions.some((definition) => definition.id === status.run.definition.id),
        2,
      )
      const records = await Promise.all(
        definitions.map(async (definition) => {
          const path = join(
            workspace,
            '.dsh/workflows/records',
            definition.id,
            'auth',
            `${definition.steps[0]?.review?.phase ?? ''}.json`,
          )
          return JSON.parse(await readFile(path, 'utf8')) as { verdict: string }
        }),
      )
      expect(records.map((record) => record.verdict)).toEqual(['PASS', 'PASS'])
    } finally {
      unregister()
    }
  })

  it('publishes the frozen whole-spec verdict while the live artifacts change', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const definition = validateDefinition({
      v: 1,
      id: 'native-spec-review',
      name: 'Native spec review',
      version: 1,
      trigger: { kind: 'turn.stopping', match: {}, mode: 'shadow', dedupe: 'turn' },
      settings: {
        allowModelStart: true,
        risk: 'low',
        gateOwnership: 'own',
        maxBlocks: 3,
        allowIntent: false,
        gate: 'review',
        gateIdentity: 'native-spec-review',
      },
      steps: [
        {
          id: 'review',
          title: 'Review the whole change spec',
          executor: 'review',
          review: { target: 'codex', instruction: 'review-spec', scope: 'whole', phase: 'spec' },
          evidence: {
            kind: 'record',
            rule: 'native-spec-review',
            change: '{name}',
            phase: 'spec',
            scope: 'whole',
            verdicts: ['PASS', 'ERROR'],
            digest: 'current',
            path: '.dsh/workflows/records/native-spec-review/{name}/spec.json',
          },
          next: 'end',
          blockTurnClose: true,
        },
      ],
    })
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const run = createRun({
        definition: definition.id,
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace,
        context: { name: 'auth' },
        steps: ['review'],
        now: 1_000,
      })
      await writeRun(workspace, run, auth)
      const frozenDigest = await currentSpecDigest(workspace, 'auth')
      if (frozenDigest === undefined) throw new Error('the change digest is missing')
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      await host.waitForActivation(1)
      // Edit a reviewed plan artifact while the snapshot review runs: the frozen
      // verdict still publishes, with no input-change ERROR, and its record is
      // stale against the edited artifacts.
      await writeFile(
        join(workspace, 'openspec', 'changes', 'auth', 'design.md'),
        '# Design\n\nAn edited decision.\n',
        'utf8',
      )
      host.releases[0]?.()
      const recordPath = join(
        workspace,
        '.dsh',
        'workflows',
        'records',
        'native-spec-review',
        'auth',
        'spec.json',
      )
      await host.signals.waitForReview(
        (status) => status.workspace === workspace && status.run.id === run.id,
      )
      const record = JSON.parse(await readFile(recordPath, 'utf8')) as Record<string, unknown>
      expect(record.verdict).toBe('PASS')
      expect(record.error).toBeUndefined()
      expect(record.digest).toBe(reviewDigest({ scope: 'whole', specDigest: frozenDigest }))
      const liveDigest = await currentSpecDigest(workspace, 'auth')
      expect(liveDigest).not.toBe(frozenDigest)
      expect(record.digest).not.toBe(
        reviewDigest({ scope: 'whole', specDigest: liveDigest as string }),
      )
      // The step is not done from a stale record: the unit is due again.
      const settled = await readAuthenticatedRun(workspace, run.id, auth)
      expect(settled?.steps[0]?.state).not.toBe('done')
      // Wait for the settlement cleanup before the next close starts a round.
      await waitForDirectoryEmpty(join(workspace, SNAPSHOTS))
      // The next close starts the next round on the same unit key and, while it
      // is live, is the silent waiting close.
      const steered = host.steers.length
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
      await host.waitForActivation(2)
      expect(host.steers).toHaveLength(steered)
      host.releases[1]?.()
      await host.signals.waitForRun(
        (event) =>
          event.run.id === run.id &&
          event.run.steps[0]?.id === 'review' &&
          event.run.steps[0]?.state === 'done',
      )
    } finally {
      unregister()
    }
  })

  it('discards a live-fallback whole-spec verdict when a reviewed artifact changes', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    // The project's own negation keeps `.dsh` unignored even after the automatic
    // exclude rule: the snapshot is refused and the review falls back to the
    // live artifacts under the mutation guard.
    await writeFile(join(workspace, '.gitignore'), '.dsh/\n!.dsh/\n', 'utf8')
    const definition = validateDefinition({
      v: 1,
      id: 'fallback-spec-review',
      name: 'Fallback spec review',
      version: 1,
      trigger: { kind: 'turn.stopping', match: {}, mode: 'shadow', dedupe: 'turn' },
      settings: {
        allowModelStart: true,
        risk: 'low',
        gateOwnership: 'own',
        maxBlocks: 3,
        allowIntent: false,
        gate: 'review',
        gateIdentity: 'fallback-spec-review',
      },
      steps: [
        {
          id: 'review',
          title: 'Review the whole change spec',
          executor: 'review',
          review: { target: 'codex', instruction: 'review-spec', scope: 'whole', phase: 'spec' },
          evidence: {
            kind: 'record',
            rule: 'fallback-spec-review',
            change: '{name}',
            phase: 'spec',
            scope: 'whole',
            verdicts: ['PASS', 'ERROR'],
            digest: 'current',
            path: '.dsh/workflows/records/fallback-spec-review/{name}/spec.json',
          },
          next: 'end',
          blockTurnClose: true,
        },
      ],
    })
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const run = createRun({
        definition: definition.id,
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace,
        context: { name: 'auth' },
        steps: ['review'],
        now: 1_000,
      })
      await writeRun(workspace, run, auth)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      await host.waitForActivation(1)
      await writeFile(
        join(workspace, 'openspec', 'changes', 'auth', 'proposal.md'),
        '# Proposal\n\nAn edit-read-restore cannot pass this guard.\n',
        'utf8',
      )
      host.releases[0]?.()
      const recordPath = join(
        workspace,
        '.dsh',
        'workflows',
        'records',
        'fallback-spec-review',
        'auth',
        'spec.json',
      )
      await host.signals.waitForReview(
        (status) => status.workspace === workspace && status.run.id === run.id,
      )
      const record = JSON.parse(await readFile(recordPath, 'utf8')) as Record<string, unknown>
      expect(record.verdict).toBe('ERROR')
      expect(record.failureClass).toBe('reviewed-inputs-changed')
    } finally {
      unregister()
    }
  })

  it.each([
    { name: 'changes the skip_specs marker', restore: false },
    { name: 'changes and restores the skip_specs marker', restore: true },
  ])('discards a live-fallback whole-spec verdict when the run $name', async ({ restore }) => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    // A spec-less change: the marker is the reviewed eligibility state.
    await rm(join(workspace, 'openspec', 'changes', 'auth', 'specs'), {
      recursive: true,
      force: true,
    })
    const markerPath = join(workspace, 'openspec', 'changes', 'auth', '.openspec.yaml')
    const original = 'schema: spec-driven\nskip_specs: true\n'
    await writeFile(markerPath, original, 'utf8')
    // The project's own negation keeps `.dsh` unignored: the snapshot is refused
    // and the review falls back to the live artifacts under the mutation guard.
    await writeFile(join(workspace, '.gitignore'), '.dsh/\n!.dsh/\n', 'utf8')
    const definition = validateDefinition({
      v: 1,
      id: 'fallback-marker-review',
      name: 'Fallback marker review',
      version: 1,
      trigger: { kind: 'turn.stopping', match: {}, mode: 'shadow', dedupe: 'turn' },
      settings: {
        allowModelStart: true,
        risk: 'low',
        gateOwnership: 'own',
        maxBlocks: 3,
        allowIntent: false,
        gate: 'review',
        gateIdentity: 'fallback-marker-review',
      },
      steps: [
        {
          id: 'review',
          title: 'Review the whole change spec',
          executor: 'review',
          review: { target: 'codex', instruction: 'review-spec', scope: 'whole', phase: 'spec' },
          evidence: {
            kind: 'record',
            rule: 'fallback-marker-review',
            change: '{name}',
            phase: 'spec',
            scope: 'whole',
            verdicts: ['PASS', 'ERROR'],
            digest: 'current',
            path: '.dsh/workflows/records/fallback-marker-review/{name}/spec.json',
          },
          next: 'end',
          blockTurnClose: true,
        },
      ],
    })
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const run = createRun({
        definition: definition.id,
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace,
        context: { name: 'auth' },
        steps: ['review'],
        now: 1_000,
      })
      await writeRun(workspace, run, auth)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      await host.waitForActivation(1)
      await writeFile(markerPath, 'schema: spec-driven\nskip_specs: false\n', 'utf8')
      if (restore) await writeFile(markerPath, original, 'utf8')
      host.releases[0]?.()
      const recordPath = join(
        workspace,
        '.dsh',
        'workflows',
        'records',
        'fallback-marker-review',
        'auth',
        'spec.json',
      )
      await host.signals.waitForReview(
        (status) => status.workspace === workspace && status.run.id === run.id,
      )
      const record = JSON.parse(await readFile(recordPath, 'utf8')) as Record<string, unknown>
      expect(record.verdict).toBe('ERROR')
      expect(record.failureClass).toBe('reviewed-inputs-changed')
      expect(String(record.error)).toContain('.openspec.yaml')
    } finally {
      unregister()
    }
  })

  it('normalizes task ticks and approvals out of the change artifact digest', async () => {
    const workspace = await gitWorkspace()
    const before = await currentSpecDigest(workspace, 'auth')
    if (before === undefined) throw new Error('the change digest is missing')
    const changeDir = join(workspace, 'openspec', 'changes', 'auth')
    await writeFile(join(changeDir, 'tasks.md'), '- [x] 1.1 Task\n', 'utf8')
    expect(await currentSpecDigest(workspace, 'auth')).toBe(before)
    // A portable approval is not a reviewed plan artifact.
    await mkdir(join(changeDir, 'reviews'), { recursive: true })
    await writeFile(join(changeDir, 'reviews', '0123456789abcdef.json'), '{}\n', 'utf8')
    expect(await currentSpecDigest(workspace, 'auth')).toBe(before)
    // A reviewed plan artifact does move the digest.
    await writeFile(join(changeDir, 'design.md'), '# Design\n\nA new decision.\n', 'utf8')
    expect(await currentSpecDigest(workspace, 'auth')).not.toBe(before)
  })

  it('accepts the creation spec PASS after later task ticks without refreshing it', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const creationDigest = await currentSpecDigest(workspace, 'auth')
    if (creationDigest === undefined) throw new Error('the creation digest is missing')
    // The whole-spec review passed while the task was unchecked, and the owner
    // adoption receipt was issued at that creation digest.
    const specRecordDir = join(workspace, '.dsh', 'workflows', 'records', 'spec-review', 'auth')
    await mkdir(specRecordDir, { recursive: true })
    await writeFile(
      join(specRecordDir, 'spec.json'),
      `${JSON.stringify({ rule: 'spec-review', change: 'auth', phase: 'spec', scope: 'whole', verdict: 'PASS', digest: creationDigest, findings: [], time: '2026-11-17T00:00:00.000Z', target: { provider: 'codex-subagent' } })}\n`,
      'utf8',
    )
    await issueAdoptionReceipt(workspace, 'auth', creationDigest, auth, 3_000)
    // Later work ticks the task and writes its portable approval.
    const changeDir = join(workspace, 'openspec', 'changes', 'auth')
    await writeFile(join(changeDir, 'tasks.md'), '- [x] 1.1 Task\n', 'utf8')
    expect(await currentSpecDigest(workspace, 'auth')).toBe(creationDigest)
    const taskId = taskIdOf('Task')
    await mkdir(join(changeDir, 'reviews'), { recursive: true })
    await writeFile(
      join(changeDir, 'reviews', `${taskId}.json`),
      `${JSON.stringify({ rule: 'task-review', change: 'auth', scope: 'task', taskId, digest: 'a'.repeat(64), verdict: 'PASS', findings: [], target: { provider: 'codex-subagent' }, time: '2026-11-17T00:01:00.000Z' })}\n`,
      'utf8',
    )
    // A current integration PASS over the ticked worktree binds the content tree.
    const tree = await reviewInputTree(
      workspace,
      { dir: changeDir },
      defaultGit,
      AbortSignal.timeout(10_000),
    )
    const integrationRecordDir = join(
      workspace,
      '.dsh',
      'workflows',
      'records',
      'integration-review',
      'auth',
    )
    await mkdir(integrationRecordDir, { recursive: true })
    await writeFile(
      join(integrationRecordDir, 'integration.json'),
      `${JSON.stringify({ rule: 'integration-review', change: 'auth', phase: 'integration', scope: 'whole', verdict: 'PASS', digest: reviewDigest({ scope: 'whole', specDigest: creationDigest, tree }), findings: [], conformance: [], time: '2026-11-17T00:02:00.000Z', target: { provider: 'codex-subagent' } })}\n`,
      'utf8',
    )
    // The archive accepts the creation PASS: no spec re-review, no new receipt.
    const host = delayedReviewHost(workspace, 'PASS')
    apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
    const decision = (await host.emit(
      'tools/pre-execute',
      {
        agent: host.agent,
        callId: 'archive-after-ticks',
        name: 'pwsh',
        arguments: { command: 'openspec archive auth' },
      },
      async () => ({ kind: 'continue' }),
    )) as { kind?: string; reason?: string } | undefined
    if (decision?.kind === 'deny') {
      throw new Error(`the creation PASS was not durable: ${decision.reason ?? ''}`)
    }
    expect(decision?.kind).not.toBe('deny')
    expect(await readReceipt(workspace, 'auth', auth)).toMatchObject({ kind: 'adoption' })
  })

  it('does not complete a shipped review step from an ERROR record', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const digest = await currentSpecDigest(workspace, 'auth')
    if (digest === undefined) throw new Error('the change digest is missing')
    const recordDir = join(workspace, '.dsh', 'workflows', 'records', 'spec-review', 'auth')
    await mkdir(recordDir, { recursive: true })
    await writeFile(
      join(recordDir, 'spec.json'),
      `${JSON.stringify({ rule: 'spec-review', change: 'auth', phase: 'spec', scope: 'whole', verdict: 'ERROR', digest: reviewDigest({ scope: 'whole', specDigest: digest }), findings: [], failureClass: 'invalid-output', error: 'the reviewer returned prose only', time: '2026-11-17T00:00:00.000Z', target: { provider: 'codex-subagent' } })}\n`,
      'utf8',
    )
    const host = delayedReviewHost(workspace, 'PASS')
    apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
    const run = createRun({
      definition: 'spec-review',
      trigger: 'turn.stopping',
      session: 'session-1',
      workspace,
      context: { name: 'auth' },
      steps: ['review'],
      now: 1_000,
    })
    await writeRun(workspace, run, auth)
    await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
    const settled = await readAuthenticatedRun(workspace, run.id, auth)
    // A stored terminal ERROR at the current digest settles the step failed: no
    // new reviewer starts for the same snapshot, and the reason names the verdict.
    expect(settled?.steps[0]?.state).toBe('failed')
    expect(settled?.steps[0]?.reason).toContain('settled on ERROR (invalid-output)')
    // Give a stray reviewer publication the chance to appear before asserting none did.
    await new Promise((resolve) => setTimeout(resolve, 200))
    const record = JSON.parse(await readFile(join(recordDir, 'spec.json'), 'utf8')) as {
      verdict: string
    }
    expect(record.verdict).toBe('ERROR')
  })

  it.each(['FINDINGS', 'PASS'] as const)(
    'keeps a nonCritical review required past the old soft budget and publishes the late %s verdict',
    async (verdict) => {
      process.env.DSH_WORKFLOWS_HOST_KEY = KEY
      const workspace = await gitWorkspace()
      const definition = validateDefinition({
        v: 1,
        id: 'native-integration-review',
        name: 'Native integration review',
        version: 1,
        trigger: { kind: 'turn.stopping', match: {}, mode: 'shadow', dedupe: 'turn' },
        settings: {
          allowModelStart: true,
          risk: 'low',
          gateOwnership: 'own',
          maxBlocks: 1,
          allowIntent: false,
          gate: 'review',
          gateIdentity: 'native-integration-review',
        },
        steps: [
          {
            id: 'review',
            title: 'Review the worktree',
            executor: 'review',
            review: {
              target: 'codex',
              instruction: 'review-integration',
              scope: 'whole',
              phase: 'integration',
            },
            evidence: {
              kind: 'record',
              rule: 'native-integration-review',
              change: '{name}',
              scope: 'whole',
              phase: 'integration',
              verdicts: ['PASS', 'ERROR'],
              digest: 'current-worktree',
              path: '.dsh/workflows/records/native-integration-review/{name}/integration.json',
            },
            next: 'end',
            blockTurnClose: true,
            nonCritical: true,
          },
        ],
      })
      const unregister = registerTestDefinition({
        source: 'workflows-test',
        definitions: [definition],
      })
      const host = delayedReviewHost(workspace, verdict)
      try {
        apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
        const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
        const run = createRun({
          definition: definition.id,
          trigger: 'turn.stopping',
          session: 'session-1',
          workspace,
          context: { name: 'auth' },
          steps: ['review'],
          now: 1_000,
        })
        await writeRun(workspace, run, auth)
        // The first close refuses once and starts the delayed reviewer.
        await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
        await host.waitForActivation(1)
        // The second close is the waiting close: the old soft settlement is
        // gone, so the run stays open and records no violation.
        await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
        const waiting = await readAuthenticatedRun(workspace, run.id, auth)
        expect(['running', 'blocked']).toContain(waiting?.status)
        expect(waiting?.reason).not.toBe(SOFT_SETTLEMENT)
        expect(waiting?.violations).toHaveLength(0)
        expect(waiting?.steps[0]?.state).not.toBe('cancelled')
        // The delayed verdict publishes and settles the step.
        host.releases[0]?.()
        await host.disposed
        const recordPath = join(
          workspace,
          '.dsh/workflows/records/native-integration-review/auth/integration.json',
        )
        await host.signals.waitForReview(
          (status) => status.workspace === workspace && status.run.id === run.id,
        )
        const record = JSON.parse(await readFile(recordPath, 'utf8')) as { verdict: string }
        expect(record.verdict).toBe(verdict)
        await host.signals.waitForRun(
          (event) =>
            event.run.id === run.id &&
            event.run.steps[0]?.state === (verdict === 'PASS' ? 'done' : 'blocked'),
        )
        if (verdict === 'PASS') {
          // The next close advances the settled run to completion.
          await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
          const completed = await readAuthenticatedRun(workspace, run.id, auth)
          expect(completed?.status).toBe('completed')
          expect(completed?.violations).toHaveLength(0)
        } else {
          const after = await readAuthenticatedRun(workspace, run.id, auth)
          expect(after?.status).not.toBe('completed')
          expect(after?.steps[0]?.state).toBe('blocked')
          expect(after?.violations).toHaveLength(0)
        }
      } finally {
        unregister()
      }
    },
  )
})

/** The OpenSpec plugin's contributed intake, as the real profile registers it. */
function contributedIntake(): ReturnType<typeof validateDefinition> {
  return validateDefinition(
    JSON.parse(
      readFileSync(
        join(
          fileURLToPath(new URL('.', import.meta.url)),
          '..',
          '..',
          'plugin-openspec',
          'assets',
          'workflows',
          'change-intake.json',
        ),
        'utf8',
      ),
    ),
  )
}

describe('shared whole-spec review admission', { timeout: 300_000 }, () => {
  it('keeps the intake run when the built-in review of the shared identity is live', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const intake = contributedIntake()
    const unregister = registerTestDefinition({
      source: '@dsh-studio/plugin-openspec',
      definitions: [intake],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      // Session 2's built-in whole-spec review is running while session 1
      // advances its intake: both steps share the canonical spec-review
      // identity, its queue admission, and its record.
      const builtin = createRun({
        definition: 'spec-review',
        trigger: 'turn.stopping',
        session: 'session-2',
        workspace,
        context: { name: 'auth' },
        steps: ['review'],
        now: 1_000,
      })
      await writeRun(workspace, builtin, auth)
      let intakeRun = createRun({
        definition: 'change-intake',
        trigger: 'tool.pre-execute',
        session: 'session-1',
        workspace,
        context: { name: 'auth' },
        steps: intake.steps.map((step) => step.id),
        now: 2_000,
      })
      for (const step of ['requirements', 'architecture', 'interface', 'create-change', 'spec']) {
        intakeRun = settleStep(intakeRun, step, 'done', { at: 2_100 })
      }
      await writeRun(workspace, intakeRun, auth)
      const steersTwo: string[] = []
      const agentTwo = {
        ...host.agent,
        id: 'session-2',
        session: { id: 'session-2', header: { origin: 'root' as const } },
        steer: (message: unknown) => {
          const content = (message as { content?: Array<{ text?: string }> }).content
          const text = content?.map((block) => block.text ?? '').join('') ?? ''
          if (!text.includes(PENDING_PREPARATION)) steersTwo.push(text)
        },
      }
      // Session 2 starts the shared review and leaves it live.
      await host.emit('agent/turn-stopping', { agent: agentTwo, turn: 1 })
      await host.waitForActivation(1)
      const beforeIntake = host.steers.length
      // Session 1 must keep its own run and stay pending instead of adopting
      // the live built-in run, whose steps would replace the intake's.
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      const admitted = await readAuthenticatedRun(workspace, intakeRun.id, auth)
      expect(admitted?.definition.id).toBe('change-intake')
      expect(admitted?.steps.map((step) => step.id)).toEqual(intake.steps.map((step) => step.id))
      expect(admitted?.steps.find((step) => step.id === 'spec-review')?.state).toBe('open')
      // A live review of the shared identity covers the intake step too: the
      // close waits silently instead of steering the same unit.
      expect(host.steers).toHaveLength(beforeIntake)
      // The shared identity ran one reviewer, not two.
      expect(host.digests).toHaveLength(1)
      // A waiting run publishes no record while it waits: the shared record
      // belongs to the live attempt and does not exist yet.
      const sharedRecordPath = join(workspace, '.dsh/workflows/records/spec-review/auth/spec.json')
      expect(await readFile(sharedRecordPath, 'utf8').catch(() => undefined)).toBeUndefined()
      expect(admitted?.steps.find((step) => step.id === 'spec-review')?.evidence).toBeUndefined()
      // A waiting close submits no steer: session 2's own close ends silently
      // while its review is live (design D3).
      expect(steersTwo).toHaveLength(0)
      // The shared PASS record satisfies the intake step, so its close passes
      // and the completed intake issues its receipt.
      const release = host.releases[0]
      if (release === undefined) throw new Error('the shared review never started')
      release()
      await host.signals.waitForReview(
        (status) => status.workspace === workspace && status.run.id === builtin.id,
      )
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
      const completed = await readAuthenticatedRun(workspace, intakeRun.id, auth)
      expect(completed?.status).toBe('completed')
      expect(completed?.steps.every((step) => step.state === 'done')).toBe(true)
      expect(await readReceipt(workspace, 'auth', auth)).toMatchObject({
        kind: 'intake',
        change: 'auth',
      })
    } finally {
      unregister()
    }
  })
})

describe('review admission digest and transient live inputs', { timeout: 300_000 }, () => {
  it('reuses a whole-scope live run only at its current digest', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const definition = settlementDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as {
        execute: (
          args: Record<string, unknown>,
          context: { agent: unknown; signal?: AbortSignal },
        ) => Promise<{ text?: string }>
      }
      const start = (): Promise<AcceptedMutationReceipt> =>
        acceptMutation(
          host,
          tool.execute(
            { action: 'start', definitionId: definition.id, change: 'auth' },
            { agent: host.agent, signal: new AbortController().signal },
          ),
        )
      const first = await start()
      const firstId = first.runId
      expect(await waitUntilBounded(() => host.releases.length === 1, 30_000)).toBe(true)
      const duplicate = await start()
      expect(duplicate.runId).toBe(firstId)
      expect(duplicate.requestId).not.toBe(first.requestId)
      await writeFile(
        join(workspace, 'openspec', 'changes', 'auth', 'design.md'),
        '# Design\n\nChanged during the live review.\n',
        'utf8',
      )
      const changed = await start()
      const changedId = changed.runId
      expect(changedId).not.toBe(firstId)
      const runs = await listAuthenticatedRuns(workspace, auth)
      expect(runs.filter((run) => run.definition.id === definition.id)).toHaveLength(2)
    } finally {
      for (const release of host.releases) release()
      unregister()
    }
  })

  it('discards a live verdict when a skip_specs marker is created, read, and removed', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const markerPath = join(workspace, 'openspec', 'changes', 'auth', '.openspec.yaml')
    await writeFile(join(workspace, '.gitignore'), '.dsh/\n!.dsh/\n', 'utf8')
    const definition = validateDefinition({
      v: 1,
      id: 'fallback-transient-marker-review',
      name: 'Fallback transient marker review',
      version: 1,
      trigger: { kind: 'turn.stopping', match: {}, mode: 'shadow', dedupe: 'turn' },
      settings: {
        allowModelStart: true,
        risk: 'low',
        gateOwnership: 'own',
        maxBlocks: 3,
        allowIntent: false,
        gate: 'review',
        gateIdentity: 'fallback-transient-marker-review',
      },
      steps: [
        {
          id: 'review',
          title: 'Review the whole change spec',
          executor: 'review',
          review: { target: 'codex', instruction: 'review-spec', scope: 'whole', phase: 'spec' },
          evidence: {
            kind: 'record',
            rule: 'fallback-transient-marker-review',
            change: '{name}',
            phase: 'spec',
            scope: 'whole',
            verdicts: ['PASS', 'ERROR'],
            digest: 'current',
            path: '.dsh/workflows/records/fallback-transient-marker-review/{name}/spec.json',
          },
          next: 'end',
          blockTurnClose: true,
        },
      ],
    })
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const run = createRun({
        definition: definition.id,
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace,
        context: { name: 'auth' },
        steps: ['review'],
        now: 1_000,
      })
      await writeRun(workspace, run, auth)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      await host.waitForActivation(1)
      await writeFile(markerPath, 'schema: spec-driven\nskip_specs: true\n', 'utf8')
      expect(await readFile(markerPath, 'utf8')).toContain('skip_specs: true')
      await rm(markerPath, { force: true })
      host.releases[0]?.()
      const recordPath = join(
        workspace,
        '.dsh',
        'workflows',
        'records',
        'fallback-transient-marker-review',
        'auth',
        'spec.json',
      )
      await host.signals.waitForReview(
        (status) => status.workspace === workspace && status.run.id === run.id,
      )
      const record = JSON.parse(await readFile(recordPath, 'utf8')) as Record<string, unknown>
      expect(record.verdict).toBe('ERROR')
      expect(record.failureClass).toBe('reviewed-inputs-changed')
      expect(
        await readdir(join(workspace, 'openspec', 'changes', 'auth', 'reviews')).catch(() => []),
      ).toEqual([])
    } finally {
      for (const release of host.releases) release()
      unregister()
    }
  })
})

const SECTION = { key: '1', title: '1. Section' }
const SECTION_TASKS = ['First task', 'Second task', 'Third task']
const SECTION_IDS = SECTION_TASKS.map((text) => taskIdOf(text))

/** A git-backed change whose section 1 has every task checked. */
async function sectionWorkspace(): Promise<string> {
  const workspace = await tempWorkspace()
  await cp(await templateWorkspace('section'), workspace, {
    recursive: true,
    preserveTimestamps: true,
  })
  // Git cannot store an empty directory: seed the reviews directory the shape expects.
  await mkdir(join(workspace, 'openspec', 'changes', 'auth', 'reviews'), { recursive: true })
  return workspace
}

/** One section run whose context names the whole checked coverage. */
async function startSectionRun(
  workspace: string,
  definition: ReturnType<typeof reviewDefinition>,
): Promise<{ readonly runId: string; readonly recordPath: string }> {
  const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
  const run = createRun({
    definition: definition.id,
    trigger: 'turn.stopping',
    session: 'session-1',
    workspace,
    context: {
      name: 'auth',
      taskId: sectionRecordId(SECTION.key),
      section: SECTION.key,
      sectionTitle: SECTION.title,
      taskIds: SECTION_IDS,
    },
    steps: ['review'],
    now: 1_000,
  })
  await writeRun(workspace, run, auth)
  return {
    runId: run.id,
    recordPath: join(
      workspace,
      '.dsh',
      'workflows',
      'records',
      definition.id,
      'auth',
      'tasks',
      `${sectionRecordId(SECTION.key)}.json`,
    ),
  }
}

describe('section review publication through the host', { timeout: 300_000 }, () => {
  it('preserves a matching approval and publishes only the missing section approvals', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await sectionWorkspace()
    const definition = reviewDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const changeDir = join(workspace, 'openspec', 'changes', 'auth')
      // The first task already carries a matching approval in a formatting the
      // publisher must leave byte-identical; its digest is a prior review's.
      const preserved = `${JSON.stringify(
        {
          rule: definition.id,
          change: 'auth',
          scope: 'task',
          taskId: SECTION_IDS[0],
          digest: 'b'.repeat(64),
          verdict: 'PASS',
          findings: [],
          target: { provider: 'codex-subagent' },
          time: '2026-01-01T00:00:00.000Z',
        },
        null,
        2,
      )}\n`
      const preservedPath = join(changeDir, 'reviews', `${SECTION_IDS[0]}.json`)
      await writeFile(preservedPath, preserved, 'utf8')
      const { runId, recordPath } = await startSectionRun(workspace, definition)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      await host.waitForActivation(1)
      host.releases[0]?.()
      await host.signals.waitForReview(
        (status) => status.workspace === workspace && status.run.id === runId,
      )
      const record = JSON.parse(await readFile(recordPath, 'utf8')) as {
        readonly verdict: string
        readonly digest: string
        readonly section: string
        readonly taskId: string
        readonly taskIds: string[]
      }
      expect(record).toMatchObject({
        scope: 'task',
        section: SECTION.key,
        taskId: sectionRecordId(SECTION.key),
        taskIds: SECTION_IDS,
        verdict: 'PASS',
      })
      // The matching approval stays byte-identical; the missing covered tasks
      // each get the section verdict's own approval.
      expect(await readFile(preservedPath, 'utf8')).toBe(preserved)
      for (const taskId of SECTION_IDS.slice(1)) {
        const approval = JSON.parse(
          await readFile(join(changeDir, 'reviews', `${taskId}.json`), 'utf8'),
        ) as Record<string, unknown>
        expect(approval).toMatchObject({
          rule: definition.id,
          change: 'auth',
          taskId,
          digest: record.digest,
          verdict: 'PASS',
        })
      }
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      await host.signals.waitForRun(
        (event) => event.run.id === runId && event.run.steps[0]?.state !== 'open',
      )
      expect(
        (await readAuthenticatedRun(workspace, runId, auth))?.steps[0]?.state,
        (await readAuthenticatedRun(workspace, runId, auth))?.steps[0]?.reason,
      ).toBe('done')
    } finally {
      unregister()
    }
  })

  it('replaces a malformed approval instead of preserving it', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await sectionWorkspace()
    const definition = reviewDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const changeDir = join(workspace, 'openspec', 'changes', 'auth')
      // A malformed approval that matches the reviewer identity but not the
      // portable schema: completion coverage rejects it, so the section PASS
      // must replace it rather than preserve its bytes.
      const malformed = `${JSON.stringify(
        {
          rule: definition.id,
          change: 'auth',
          scope: 'whole',
          taskId: SECTION_IDS[0],
          digest: 'not-a-digest',
          verdict: 'PASS',
          findings: [],
          target: { provider: 'codex-subagent' },
          time: '2026-01-01T00:00:00.000Z',
        },
        null,
        2,
      )}\n`
      const path = join(changeDir, 'reviews', `${SECTION_IDS[0]}.json`)
      await writeFile(path, malformed, 'utf8')
      const { runId, recordPath } = await startSectionRun(workspace, definition)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      await host.waitForActivation(1)
      host.releases[0]?.()
      await host.signals.waitForReview(
        (status) => status.workspace === workspace && status.run.id === runId,
      )
      const record = JSON.parse(await readFile(recordPath, 'utf8')) as { digest: string }
      const replaced = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
      expect(replaced).toMatchObject({
        rule: definition.id,
        change: 'auth',
        scope: 'task',
        taskId: SECTION_IDS[0],
        digest: record.digest,
        verdict: 'PASS',
      })
      expect(replaced.digest).toMatch(/^[0-9a-f]{64}$/u)
    } finally {
      unregister()
    }
  })

  it('keeps an existing approval byte-identical when a section FINDINGS names it', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await sectionWorkspace()
    const definition = reviewDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'FINDINGS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const changeDir = join(workspace, 'openspec', 'changes', 'auth')
      // A review already approved the first task. Design D4 reopens the review
      // obligation on a section FINDINGS; it never deletes that approval.
      const approval = `${JSON.stringify(
        {
          rule: definition.id,
          change: 'auth',
          scope: 'task',
          taskId: SECTION_IDS[0],
          digest: 'c'.repeat(64),
          verdict: 'PASS',
          findings: [],
          target: { provider: 'codex-subagent' },
          time: '2026-01-01T00:00:00.000Z',
        },
        null,
        2,
      )}\n`
      const path = join(changeDir, 'reviews', `${SECTION_IDS[0]}.json`)
      await writeFile(path, approval, 'utf8')
      const { runId, recordPath } = await startSectionRun(workspace, definition)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      await host.waitForActivation(1)
      host.releases[0]?.()
      await host.signals.waitForReview(
        (status) => status.workspace === workspace && status.run.id === runId,
      )
      const record = JSON.parse(await readFile(recordPath, 'utf8')) as { verdict: string }
      expect(record.verdict).toBe('FINDINGS')
      expect(await readFile(path, 'utf8')).toBe(approval)
      await host.signals.waitForRun(
        (event) => event.run.id === runId && event.run.steps[0]?.state === 'blocked',
      )
      const steersBefore = host.steers.length
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
      // Current FINDINGS is a repair handoff: the close is allowed silently.
      expect(host.steers.length).toBe(steersBefore)
    } finally {
      unregister()
    }
  })

  it('reopens the covered section tasks on a section FINDINGS', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await sectionWorkspace()
    const definition = reviewDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'FINDINGS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const changeDir = join(workspace, 'openspec', 'changes', 'auth')
      const { runId, recordPath } = await startSectionRun(workspace, definition)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      await host.waitForActivation(1)
      host.releases[0]?.()
      await host.signals.waitForReview(
        (status) => status.workspace === workspace && status.run.id === runId,
      )
      const record = JSON.parse(await readFile(recordPath, 'utf8')) as {
        readonly verdict: string
        readonly section: string
        readonly taskIds: string[]
      }
      expect(record).toMatchObject({ scope: 'task', section: SECTION.key, taskIds: SECTION_IDS })
      expect(record.verdict).toBe('FINDINGS')
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      await host.signals.waitForRun(
        (event) => event.run.id === runId && event.run.steps[0]?.state === 'blocked',
      )
      const blocked = await readAuthenticatedRun(workspace, runId, auth)
      expect(blocked?.steps[0]?.state).toBe('blocked')
      expect(blocked?.steps[0]?.reason).toContain('FINDINGS')
      expect(blocked?.status).not.toBe('completed')
      // No covered task is approved, so every one of them still needs a review.
      for (const taskId of SECTION_IDS) {
        expect(
          await readFile(join(changeDir, 'reviews', `${taskId}.json`), 'utf8').catch(
            () => undefined,
          ),
        ).toBeUndefined()
      }
      // The next close keeps the section obligation open instead of passing it.
      const steersBefore = host.steers.length
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
      // Current FINDINGS is a repair handoff: the close is allowed silently.
      expect(host.steers.length).toBe(steersBefore)
      expect((await readAuthenticatedRun(workspace, runId, auth))?.status).not.toBe('completed')
    } finally {
      unregister()
    }
  })
})

describe('review round settlement', { timeout: 300_000 }, () => {
  it('settles an explicit start on FINDINGS and starts no reviewer on later closes', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const definition = settlementDefinition('settle')
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(
      workspace,
      'FINDINGS',
      [
        {
          severity: 'P1',
          class: 'state-persistence',
          title: 'Lost write',
          evidence: 'the first write is lost',
          fix: 'persist the write',
        },
        {
          severity: 'P1',
          class: 'state-persistence',
          title: 'Lost second write',
          evidence: 'the second write is lost',
          fix: 'persist the write',
        },
      ],
      { autoPassLabels: ['delegation:spec-review'] },
    )
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const run = createRun({
        definition: definition.id,
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace,
        context: { name: 'auth', explicitReview: true },
        steps: ['review'],
        now: 1_000,
      })
      await writeRun(workspace, run, auth)
      await recordInvolvement(workspace, run.session, 'auth')
      const recordPath = join(
        workspace,
        '.dsh',
        'workflows',
        'records',
        'settle-spec-review',
        'auth',
        'settle.json',
      )
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      await host.waitForActivation(1)
      host.releases[0]?.()
      await host.signals.waitForReview(
        (status) =>
          status.workspace === workspace &&
          status.run.id === run.id &&
          status.verdict === 'FINDINGS',
      )
      const stepState = async (): Promise<string | undefined> =>
        (await readAuthenticatedRun(workspace, run.id, auth))?.steps[0]?.state
      await host.signals.waitForRun(
        (event) => event.run.id === run.id && event.run.steps[0]?.state === 'blocked',
      )
      // The first publish itself names the concentrated class before any reuse.
      const published = await readAuthenticatedRun(workspace, run.id, auth)
      const publishedReason = published?.steps[0]?.reason
      if (publishedReason === undefined) throw new Error('the first publish wrote no reason')
      expect(publishedReason).toContain('concentrated classes: state-persistence (2)')
      const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as
        | {
            execute: (
              args: Record<string, unknown>,
              context: { agent: unknown; signal?: AbortSignal },
            ) => Promise<{ text?: string }>
          }
        | undefined
      // The explicit round's verdict settles every later automatic close:
      // current FINDINGS is a repair handoff and starts no second reviewer.
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
      const steers = host.steers.join('\n')
      expect(steers).toBe('')
      expect(await stepState()).toBe('blocked')
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 3 })
      await new Promise((resolve) => setTimeout(resolve, 200))
      expect(host.releases).toHaveLength(1)
      expect(host.digests).toHaveLength(1)
      // Once the publishing run's review is orphaned, its per-run status echoes
      // the persisted settlement reason (bounded to 200 characters) and never
      // renders a second class line of its own.
      const status = await tool?.execute({ action: 'status', runId: run.id }, { agent: host.agent })
      const statusText = status?.text ?? ''
      expect(statusText).toContain('review orphaned')
      expect(statusText).toContain(publishedReason.slice(0, 200))
      expect(statusText.split('concentrated classes').length).toBe(2)
      expect(statusText).toContain('FINDINGS')
      // A resumed run keeps its interruption reason at the run level; the
      // persisted settlement still outranks it for the orphaned step.
      const blocked = await readAuthenticatedRun(workspace, run.id, auth)
      if (blocked === undefined) throw new Error('the published run disappeared')
      await writeRun(
        workspace,
        setRunStatus(
          blocked,
          blocked.status,
          blocked.updatedAt + 1,
          'the host process ended while this run was unfinished',
        ),
        auth,
      )
      const resumedStatus = await tool?.execute(
        { action: 'status', runId: run.id },
        { agent: host.agent },
      )
      expect(resumedStatus?.text ?? '').toContain('review orphaned')
      expect(resumedStatus?.text ?? '').toContain(publishedReason.slice(0, 200))
      expect(resumedStatus?.text ?? '').not.toContain('the host process ended')
      // An explicit start for the settled unit dispatches exactly one reviewer.
      await writeFile(
        join(workspace, 'openspec', 'changes', 'auth', 'design.md'),
        '# Design\n\nA changed decision.\n',
        'utf8',
      )
      const firstRecordDigest = (
        JSON.parse(await readFile(recordPath, 'utf8')) as {
          readonly digest: string
        }
      ).digest
      if (tool === undefined) throw new Error('the workflows tool was not registered')
      const started = await acceptMutation(
        host,
        tool.execute(
          { action: 'start', definitionId: definition.id, change: 'auth' },
          { agent: host.agent, signal: new AbortController().signal },
        ),
      )
      expect(started.runId).not.toBe(run.id)
      await host.waitForActivation(2)
      expect(host.digests).toHaveLength(2)
      // The second explicit round publishes at the new digest; the older
      // explicit run must not re-arm its bypass against the replaced record.
      host.releases[1]?.()
      await host.signals.waitForReview(
        (status) =>
          status.workspace === workspace &&
          status.run.definition.id === definition.id &&
          status.run.id !== run.id &&
          status.recordPath !== undefined,
      )
      const secondRecord = JSON.parse(await readFile(recordPath, 'utf8')) as {
        readonly digest: string
      }
      expect(secondRecord.digest).not.toBe(firstRecordDigest)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 4 })
      await new Promise((resolve) => setTimeout(resolve, 200))
      expect(host.releases).toHaveLength(2)
      expect(host.digests).toHaveLength(2)
      const settled = await readAuthenticatedRun(workspace, run.id, auth)
      expect(settled?.steps[0]?.state).toBe('blocked')
    } finally {
      unregister()
    }
  }, 300_000)

  it('reuses a stored section PASS through its covered approvals without a reviewer', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await sectionWorkspace()
    const definition = reviewDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const recordId = sectionRecordId(SECTION.key)
      const digest = 'c'.repeat(64)
      const recordPath = join(
        workspace,
        '.dsh',
        'workflows',
        'records',
        definition.id,
        'auth',
        'tasks',
        `${recordId}.json`,
      )
      await mkdir(join(recordPath, '..'), { recursive: true })
      await writeFile(
        recordPath,
        `${JSON.stringify({
          definition: definition.id,
          rule: definition.id,
          change: 'auth',
          phase: 'task',
          scope: 'task',
          taskId: recordId,
          section: SECTION.key,
          sectionTitle: SECTION.title,
          taskIds: SECTION_IDS,
          digest,
          verdict: 'PASS',
          findings: [],
          target: { provider: 'codex-subagent' },
          reviewer: 'codex',
          time: '2026-01-01T00:00:00.000Z',
        })}\n`,
        'utf8',
      )
      for (const taskId of SECTION_IDS) {
        await writeFile(
          join(workspace, 'openspec', 'changes', 'auth', 'reviews', `${taskId}.json`),
          `${JSON.stringify({
            rule: definition.id,
            change: 'auth',
            scope: 'task',
            taskId,
            digest,
            verdict: 'PASS',
            findings: [],
            target: { provider: 'codex-subagent' },
            time: '2026-01-01T00:00:00.000Z',
          })}\n`,
          'utf8',
        )
      }
      const run = createRun({
        definition: definition.id,
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace,
        context: {
          name: 'auth',
          taskId: recordId,
          section: SECTION.key,
          sectionTitle: SECTION.title,
          taskIds: SECTION_IDS,
          explicitReview: true,
        },
        steps: ['review'],
        now: 1_000,
      })
      await writeRun(workspace, run, auth)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      await new Promise((resolve) => setTimeout(resolve, 200))
      // The old check looked for an approval keyed by the synthetic section id
      // and blocked this reuse; the covered approvals now settle the step.
      expect(host.digests).toHaveLength(0)
      const settled = await readAuthenticatedRun(workspace, run.id, auth)
      expect(settled?.steps[0]?.state).toBe('done')
    } finally {
      unregister()
    }
  })

  it.each(['FINDINGS', 'PASS'] as const)(
    'settles a section %s record published from the live fallback',
    async (verdict) => {
      process.env.DSH_WORKFLOWS_HOST_KEY = KEY
      const workspace = await sectionWorkspace()
      // The project's own negation keeps `.dsh` unignored after the automatic
      // exclude rule, so the snapshot is refused and the review uses the live
      // worktree under the mutation guard.
      await writeFile(join(workspace, '.gitignore'), '.dsh/\n!.dsh/\n', 'utf8')
      const definition = reviewDefinition()
      const unregister = registerTestDefinition({
        source: 'workflows-test',
        definitions: [definition],
      })
      const host = delayedReviewHost(workspace, verdict)
      try {
        apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
        const { runId, recordPath } = await startSectionRun(workspace, definition)
        await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
        await host.waitForActivation(1)
        host.releases[0]?.()
        await host.signals.waitForReview(
          (status) => status.workspace === workspace && status.run.id === runId,
        )
        const record = JSON.parse(await readFile(recordPath, 'utf8')) as {
          readonly verdict: string
          readonly worktreeDigest?: string
        }
        expect(record.verdict).toBe(verdict)
        // No snapshot could be built: the record binds the live worktree digest.
        expect(record.worktreeDigest).toBeDefined()
        await host.signals.waitForRun(
          (event) => event.run.id === runId && event.run.steps[0]?.state !== 'open',
        )
        await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
        await new Promise((resolve) => setTimeout(resolve, 200))
        expect(host.digests).toHaveLength(1)
      } finally {
        unregister()
      }
    },
  )

  it('settles a stored fallback PASS without a reviewer', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await sectionWorkspace()
    await writeFile(join(workspace, '.gitignore'), '.dsh/\n!.dsh/\n', 'utf8')
    const definition = reviewDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const recordId = sectionRecordId(SECTION.key)
      const recordPath = join(
        workspace,
        '.dsh',
        'workflows',
        'records',
        definition.id,
        'auth',
        'tasks',
        `${recordId}.json`,
      )
      await mkdir(join(recordPath, '..'), { recursive: true })
      await writeFile(
        recordPath,
        `${JSON.stringify({
          definition: definition.id,
          rule: definition.id,
          change: 'auth',
          phase: 'task',
          scope: 'task',
          taskId: recordId,
          section: SECTION.key,
          sectionTitle: SECTION.title,
          taskIds: SECTION_IDS,
          digest: 'e'.repeat(64),
          worktreeDigest: 'f'.repeat(64),
          verdict: 'PASS',
          findings: [],
          target: { provider: 'codex-subagent' },
          reviewer: 'codex',
          time: '2026-01-01T00:00:00.000Z',
        })}\n`,
        'utf8',
      )
      const run = createRun({
        definition: definition.id,
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace,
        context: {
          name: 'auth',
          taskId: recordId,
          section: SECTION.key,
          sectionTitle: SECTION.title,
          taskIds: SECTION_IDS,
        },
        steps: ['review'],
        now: 1_000,
      })
      await writeRun(workspace, run, auth)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      await new Promise((resolve) => setTimeout(resolve, 200))
      // The fallback PASS record settles the unit without a second reviewer.
      expect(host.digests).toHaveLength(0)
      const settled = await readAuthenticatedRun(workspace, run.id, auth)
      expect(settled?.steps[0]?.state).toBe('done')
    } finally {
      unregister()
    }
  })

  it('starts exactly one whole-scope round after the reviewed digest moves', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const definition = settlementDefinition('settle')
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS', [], {
      autoPassLabels: ['delegation:spec-review'],
    })
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const specDigest = await currentSpecDigest(workspace, 'auth')
      if (specDigest === undefined) throw new Error('the change digest is missing')
      const recordPath = join(
        workspace,
        '.dsh',
        'workflows',
        'records',
        'settle-spec-review',
        'auth',
        'settle.json',
      )
      await mkdir(join(recordPath, '..'), { recursive: true })
      await writeFile(
        recordPath,
        `${JSON.stringify({
          definition: definition.id,
          rule: definition.id,
          change: 'auth',
          phase: 'settle',
          scope: 'whole',
          digest: reviewDigest({ scope: 'whole', specDigest }),
          verdict: 'FINDINGS',
          findings: [
            {
              severity: 'P1',
              class: 'missing-test',
              title: 'No test',
              evidence: 'the change has no test',
              fix: 'add the test',
            },
          ],
          target: { provider: 'codex-subagent' },
          reviewer: 'codex',
          time: '2026-01-01T00:00:00.000Z',
        })}\n`,
        'utf8',
      )
      const run = createRun({
        definition: definition.id,
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace,
        context: { name: 'auth' },
        steps: ['review'],
        now: 1_000,
      })
      await writeRun(workspace, run, auth)
      await recordInvolvement(workspace, run.session, 'auth')
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      expect(host.steers.join('\n')).toBe('')
      expect(host.digests).toHaveLength(0)
      // The reviewed artifacts move: exactly one round becomes eligible.
      await writeFile(
        join(workspace, 'openspec', 'changes', 'auth', 'design.md'),
        '# Design\n\nA changed decision.\n',
        'utf8',
      )
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
      await host.waitForActivation(1)
      // A live round is the waiting close and starts no second reviewer.
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 3 })
      await new Promise((resolve) => setTimeout(resolve, 200))
      expect(host.digests).toHaveLength(1)
      host.releases[0]?.()
      await host.signals.waitForRun(
        (event) => event.run.id === run.id && event.run.steps[0]?.state !== 'open',
      )
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 4 })
      await new Promise((resolve) => setTimeout(resolve, 200))
      expect(host.digests).toHaveLength(1)
    } finally {
      unregister()
    }
  })

  it('supersedes a verdict-less interrupted round with one fresh reviewer', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      // The predecessor is another session's run, so it is not resumable here:
      // the fresh round supersedes it instead of resuming it.
      const predecessor = createRun({
        definition: 'spec-review',
        definitionVersion: 1,
        trigger: 'turn.stopping',
        session: 'session-2',
        workspace,
        context: { name: 'auth' },
        steps: ['review'],
        id: 'run-interrupted-predecessor',
        now: 1_000,
      })
      await writeRun(
        workspace,
        { ...predecessor, status: 'interrupted', reason: 'interrupted by a host restart' },
        auth,
      )
      // Attribute the change to this session so the trigger evaluates it.
      await host.emit(
        'tools/result',
        {
          agent: host.agent,
          callId: 'call-attributed-write',
          name: 'write',
          arguments: { file_path: 'openspec/changes/auth/design.md' },
        },
        { isError: false, content: [{ type: 'text', text: 'ok' }] },
      )
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      await host.waitForActivation(1)
      const runs = await listAuthenticatedRuns(workspace, auth)
      const reviewRuns = runs.filter((entry) => entry.definition.id === 'spec-review')
      expect(reviewRuns).toHaveLength(2)
      const storedPredecessor = reviewRuns.find((entry) => entry.id === predecessor.id)
      expect(storedPredecessor?.status).toBe('cancelled')
      expect(storedPredecessor?.reason).toContain('superseded')
      const successor = reviewRuns.find((entry) => entry.id !== predecessor.id)
      expect(successor).toBeDefined()
      // The interrupted attempt carries no verdict: no record was synthesized.
      expect(
        await readFile(
          join(workspace, '.dsh', 'workflows', 'records', 'spec-review', 'auth', 'spec.json'),
          'utf8',
        ).catch(() => undefined),
      ).toBeUndefined()
    } finally {
      host.releases[0]?.()
    }
  })

  it('dispatches an eligible round when a published section PASS lacks a covered approval', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await sectionWorkspace()
    const host = delayedReviewHost(workspace, 'PASS')
    apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
    // Keep the change incomplete so the integration trigger stays out of this
    // fixture; the section coverage is unchanged.
    const planPath = join(workspace, 'openspec', 'changes', 'auth', 'tasks.md')
    await writeFile(planPath, `${await readFile(planPath, 'utf8')}\n- [ ] 9.9 Later task\n`, 'utf8')
    const definition = definitionsRegistry.installed('task-review')?.definition
    if (definition === undefined) throw new Error('the shipped task review is missing')
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const recordId = sectionRecordId(SECTION.key)
    const recordPath = `.dsh/workflows/records/task-review/auth/tasks/${recordId}.json`
    const digest = 'e'.repeat(64)
    await mkdir(join(workspace, recordPath, '..'), { recursive: true })
    await writeFile(
      join(workspace, recordPath),
      `${JSON.stringify({
        definition: 'task-review',
        rule: 'task-review',
        change: 'auth',
        phase: 'task',
        scope: 'task',
        taskId: recordId,
        section: SECTION.key,
        sectionTitle: SECTION.title,
        taskIds: SECTION_IDS,
        digest,
        verdict: 'PASS',
        findings: [],
        target: { provider: 'codex-subagent' },
        reviewer: 'codex',
        time: '2026-01-01T00:00:00.000Z',
      })}\n`,
      'utf8',
    )
    // Only two of the three covered approvals exist.
    for (const taskId of SECTION_IDS.slice(0, 2)) {
      await writeFile(
        join(workspace, 'openspec', 'changes', 'auth', 'reviews', `${taskId}.json`),
        `${JSON.stringify({
          rule: 'task-review',
          change: 'auth',
          scope: 'task',
          taskId,
          digest,
          verdict: 'PASS',
          findings: [],
          target: { provider: 'codex-subagent' },
          time: '2026-01-01T00:00:00.000Z',
        })}\n`,
        'utf8',
      )
    }
    const run = createRun({
      definition: 'task-review',
      trigger: 'turn.stopping',
      session: 'session-1',
      workspace,
      context: {
        name: 'auth',
        taskId: recordId,
        section: SECTION.key,
        sectionTitle: SECTION.title,
        taskIds: SECTION_IDS,
        explicitReview: true,
      },
      steps: ['review', 'complete-review'],
      now: 1_000,
    })
    // The run's own round published the record before this advance.
    await writeRun(
      workspace,
      settleStep(run, 'review', 'blocked', {
        at: 1_100,
        evidence: { kind: 'record', path: recordPath, digest },
      }),
      auth,
    )
    const stepState = async (): Promise<string | undefined> =>
      (await readAuthenticatedRun(workspace, run.id, auth))?.steps[0]?.state
    await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(await stepState()).toBe('blocked')
    // A second close still does not accept the incomplete PASS; the rejected
    // local PASS does not suppress an eligible round.
    await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(await stepState()).toBe('blocked')
    expect(host.digests.length).toBeGreaterThanOrEqual(1)
  })

  it('dispatches an explicit round after the section coverage shrinks', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await sectionWorkspace()
    const definition = reviewDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const recordId = sectionRecordId(SECTION.key)
      const recordPath = join(
        workspace,
        '.dsh',
        'workflows',
        'records',
        definition.id,
        'auth',
        'tasks',
        `${recordId}.json`,
      )
      await mkdir(join(recordPath, '..'), { recursive: true })
      await writeFile(
        recordPath,
        `${JSON.stringify({
          definition: definition.id,
          rule: definition.id,
          change: 'auth',
          phase: 'task',
          scope: 'task',
          taskId: recordId,
          section: SECTION.key,
          sectionTitle: SECTION.title,
          taskIds: SECTION_IDS,
          digest: 'c'.repeat(64),
          verdict: 'FINDINGS',
          findings: [
            {
              severity: 'P1',
              class: 'missing-test',
              title: 'A finding',
              evidence: 'evidence',
              fix: 'fix it',
            },
          ],
          target: { provider: 'codex-subagent' },
          reviewer: 'codex',
          time: '2026-01-01T00:00:00.000Z',
        })}\n`,
        'utf8',
      )
      // Shrink the section: the older record covers a third task no longer checked.
      await writeFile(
        join(workspace, 'openspec', 'changes', 'auth', 'tasks.md'),
        `# Tasks\n\n## ${SECTION.title}\n\n- [x] 1.1 ${SECTION_TASKS[0]}\n- [x] 1.2 ${SECTION_TASKS[1]}\n- [ ] 1.3 ${SECTION_TASKS[2]}\n`,
        'utf8',
      )
      const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as
        | {
            execute: (
              args: Record<string, unknown>,
              context: { agent: unknown; signal?: AbortSignal },
            ) => Promise<{ text?: string }>
          }
        | undefined
      if (tool === undefined) throw new Error('the workflows tool was not registered')
      const started = await acceptMutation(
        host,
        tool.execute(
          { action: 'start', definitionId: definition.id, change: 'auth', section: SECTION.key },
          { agent: host.agent, signal: new AbortController().signal },
        ),
      )
      expect(started.runId).toEqual(expect.any(String))
      // The reduced unit is not settled from the larger record: one reviewer runs.
      await host.waitForActivation(1)
      expect(host.releases).toHaveLength(1)
    } finally {
      unregister()
    }
  })

  it('settles a unit before the scheduler enqueue', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const definition = settlementDefinition('settle')
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS', [], {
      autoPassLabels: ['delegation:spec-review'],
    })
    const enqueue = vi.spyOn(ReviewScheduler.prototype, 'enqueue')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const specDigest = await currentSpecDigest(workspace, 'auth')
      if (specDigest === undefined) throw new Error('the change digest is missing')
      // A current shipped spec PASS keeps the built-in whole-spec trigger out
      // of the enqueue spy: only the custom unit under test may be considered.
      const specRecord = join(
        workspace,
        '.dsh',
        'workflows',
        'records',
        'spec-review',
        'auth',
        'spec.json',
      )
      await mkdir(join(specRecord, '..'), { recursive: true })
      await writeFile(
        specRecord,
        `${JSON.stringify({
          rule: 'spec-review',
          change: 'auth',
          phase: 'spec',
          scope: 'whole',
          digest: reviewDigest({ scope: 'whole', specDigest }),
          verdict: 'PASS',
          findings: [],
          target: { provider: 'codex-subagent' },
          time: '2026-01-01T00:00:00.000Z',
        })}\n`,
        'utf8',
      )
      const recordPath = join(
        workspace,
        '.dsh',
        'workflows',
        'records',
        'settle-spec-review',
        'auth',
        'settle.json',
      )
      await mkdir(join(recordPath, '..'), { recursive: true })
      await writeFile(
        recordPath,
        `${JSON.stringify({
          definition: definition.id,
          rule: definition.id,
          change: 'auth',
          phase: 'settle',
          scope: 'whole',
          digest: reviewDigest({ scope: 'whole', specDigest }),
          verdict: 'FINDINGS',
          findings: [
            {
              severity: 'P1',
              class: 'missing-test',
              title: 'No test',
              evidence: 'the change has no test',
              fix: 'add the test',
            },
            {
              severity: 'P1',
              class: 'missing-test',
              title: 'No second test',
              evidence: 'the second path has no test',
              fix: 'add the second test',
            },
          ],
          target: { provider: 'codex-subagent' },
          reviewer: 'codex',
          time: '2026-01-01T00:00:00.000Z',
        })}\n`,
        'utf8',
      )
      const run = createRun({
        definition: definition.id,
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace,
        context: { name: 'auth' },
        steps: ['review'],
        now: 1_000,
      })
      await writeRun(workspace, run, auth)
      await recordInvolvement(workspace, run.session, 'auth')
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      expect(host.steers.join('\n')).toBe('')
      expect(enqueue).not.toHaveBeenCalled()
      expect(host.digests).toHaveLength(0)
      const stored = await readAuthenticatedRun(workspace, run.id, auth)
      expect(stored?.steps[0]?.state).toBe('blocked')
      expect(stored?.steps[0]?.reason).toContain('concentrated classes: missing-test (2)')
    } finally {
      enqueue.mockRestore()
      unregister()
    }
  })
})

describe('due review feed', { timeout: 300_000 }, () => {
  it('reports a due integration review with no run, then its live row after the explicit start', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    // The change is complete: the integration review is required from now on.
    await writeFile(join(workspace, 'openspec/changes/auth/tasks.md'), '- [x] 1.1 Task\n', 'utf8')
    await seedIntegrationReadiness(workspace)
    // An older integration PASS is history once the current worktree moves: it
    // must not suppress the due row or its explicit-start command.
    await mkdir(join(workspace, '.dsh', 'workflows', 'records', 'integration-review', 'auth'), {
      recursive: true,
    })
    await writeFile(
      join(
        workspace,
        '.dsh',
        'workflows',
        'records',
        'integration-review',
        'auth',
        'integration.json',
      ),
      `${JSON.stringify({
        definition: 'integration-review',
        rule: 'integration-review',
        change: 'auth',
        phase: 'integration',
        scope: 'whole',
        digest: 'b'.repeat(64),
        verdict: 'PASS',
        findings: [],
        target: { provider: 'codex-subagent' },
        time: '2026-01-01T00:00:00.000Z',
      })}\n`,
      'utf8',
    )
    await recordInvolvement(workspace, 'session-1', 'auth')
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
        reviewAutostart: false,
      })
      const route = host.routes.find((entry) => entry.path === LIVE_REVIEWS_ROUTE)
      if (route === undefined) throw new Error('the live review route is missing')
      interface FeedBody {
        readonly due?: ReadonlyArray<Record<string, unknown>>
        readonly live: ReadonlyArray<Record<string, unknown>>
      }
      const readFeed = async (): Promise<FeedBody> => {
        const response = await route.fetch(
          new Request(`http://localhost${LIVE_REVIEWS_ROUTE}?session=session-1`),
        )
        return (await response.json()) as FeedBody
      }
      const dueEntry = (feed: FeedBody): Record<string, unknown> | undefined =>
        feed.due?.find((entry) => entry.definition === 'integration-review')
      // A close with autostart off leaves the completed change's integration
      // unit due: no run, no verdict, only the explicit start the gate names.
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      await host.signals.waitForJournal(
        (event) => event.workspace === workspace && event.record.kind === 'agent/turn-stopping',
        1,
      )
      let feed: FeedBody = await readFeed()
      expect(dueEntry(feed)).toBeDefined()
      const due = dueEntry(feed)
      expect(due).toMatchObject({
        session: 'session-1',
        change: 'auth',
        definition: 'integration-review',
        unit: 'integration',
        title: 'Integration review',
        command: 'workflows(action: "start", definitionId: "integration-review", change: "auth")',
      })
      // A due unit is an obligation, not a review instance.
      expect(due).not.toHaveProperty('runId')
      expect(due).not.toHaveProperty('verdict')
      // Nothing started automatically.
      expect(host.digests).toHaveLength(0)
      const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as
        | {
            execute: (
              args: Record<string, unknown>,
              context: { agent: unknown; signal?: AbortSignal },
            ) => Promise<{ text?: string }>
          }
        | undefined
      if (tool === undefined) throw new Error('the workflows tool was not registered')
      const started = await acceptMutation(
        host,
        tool.execute(
          { action: 'start', definitionId: 'integration-review', change: 'auth' },
          { agent: host.agent, signal: new AbortController().signal },
        ),
      )
      expect(started.runId).toEqual(expect.any(String))
      await host.waitForActivation(1)
      // The next close refreshes the prompt runs: the due row gives way to the
      // live row of the same unit, never both.
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
      await host.signals.waitForJournal(
        (event) => event.workspace === workspace && event.record.kind === 'agent/turn-stopping',
        2,
      )
      feed = await readFeed()
      expect(feed.live.some((entry) => entry.definition === 'integration-review')).toBe(true)
      expect(feed.due?.some((entry) => entry.definition === 'integration-review')).toBe(false)
      expect(feed.live.find((entry) => entry.definition === 'integration-review')).toMatchObject({
        session: 'session-1',
        change: 'auth',
        unit: 'integration',
        state: 'live',
      })
    } finally {
      for (const release of host.releases) release()
    }
  }, 300_000)

  it('starts a due non-review definition while an autostart-disabled review stays due', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    await writeFile(join(workspace, 'openspec/changes/auth/tasks.md'), '- [x] 1.1 Task\n', 'utf8')
    await recordInvolvement(workspace, 'session-1', 'auth')
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
        reviewAutostart: false,
        checkpointApplicability: { minToolCalls: 1, requireWrite: false },
      })
      await host.emit(
        'agent/pre-step',
        {
          agent: host.agent,
          turn: 1,
          step: 1,
          messages: [],
          signal: new AbortController().signal,
          modelSelection: { provider: 'p', model: 'm' },
        },
        async () => ({ kind: 'continue' }),
      )
      await host.emit(
        'tools/result',
        { agent: host.agent, callId: 'call-1', name: 'read', arguments: {} },
        { isError: false, content: [{ type: 'text', text: 'ok' }] },
      )
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      // The guard covers only review steps: the applicable retro run still starts.
      await host.signals.waitForRun(
        (event) => event.workspace === workspace && event.run.definition.id === 'retro',
      )
      // The due task review started no reviewer; the automatic start was skipped.
      expect(host.digests).toHaveLength(0)
      const route = host.routes.find((entry) => entry.path === LIVE_REVIEWS_ROUTE)
      if (route === undefined) throw new Error('the live review route is missing')
      const feed = (await (
        await route.fetch(new Request(`http://localhost${LIVE_REVIEWS_ROUTE}?session=session-1`))
      ).json()) as { due?: ReadonlyArray<Record<string, unknown>> }
      const due = feed.due?.find((entry) => entry.definition === 'task-review')
      expect(due?.unit).toBe('tasks')
      expect(String(due?.command)).toContain('definitionId: "task-review"')
    } finally {
      for (const release of host.releases) release()
    }
  }, 300_000)

  it('does not activate a parked review run during an autostart-disabled advance', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    await recordInvolvement(workspace, 'session-1', 'auth')
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
        reviewAutostart: false,
      })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const run = createRun({
        definition: 'spec-review',
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace,
        context: { name: 'auth' },
        steps: ['review'],
        now: 1_000,
      })
      await writeRun(workspace, run, auth)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      // A parked review step is not activated by the automatic advance.
      expect(host.digests).toHaveLength(0)
      const parked = await readAuthenticatedRun(workspace, run.id, auth)
      expect(parked?.steps[0]?.state).not.toBe('done')
      // An explicit round supplies the PASS; the parked run then settles from it.
      const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as
        | {
            execute: (
              args: Record<string, unknown>,
              context: { agent: unknown; signal?: AbortSignal },
            ) => Promise<{ text?: string }>
          }
        | undefined
      if (tool === undefined) throw new Error('the workflows tool was not registered')
      const started = await acceptMutation(
        host,
        tool.execute(
          { action: 'start', definitionId: 'spec-review', change: 'auth' },
          { agent: host.agent, signal: new AbortController().signal },
        ),
      )
      expect(started.runId).toEqual(expect.any(String))
      await host.waitForActivation(1)
      host.releases[0]?.()
      // The next close settles the parked run from the explicit round's record.
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
      await host.signals.waitForRun(
        (event) => event.run.id === run.id && event.run.steps[0]?.state === 'done',
      )
    } finally {
      for (const release of host.releases) release()
    }
  }, 300_000)

  it('close dispatch starts only the fresh unit and leaves a settled unit due', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    await writeFile(
      join(workspace, 'openspec/changes/auth/tasks.md'),
      '- [x] 1.1 First task\n- [x] 1.2 Second task\n',
      'utf8',
    )
    await recordInvolvement(workspace, 'session-1', 'auth')
    const definition = definitionsRegistry.installed('task-review')?.definition
    const step = definition?.steps.find((entry) => entry.executor === 'review')
    if (definition === undefined || step === undefined) throw new Error('task review missing')
    const firstId = taskIdOf('First task')
    const digests = await currentReviewUnitDigests({
      workspace,
      change: 'auth',
      step,
      runGit: defaultGit,
    })
    if (digests.length === 0) throw new Error('the unit digest is missing')
    // A current spec PASS keeps the whole-scope trigger out of this count.
    const specDigest = await currentSpecDigest(workspace, 'auth')
    if (specDigest === undefined) throw new Error('the spec digest is missing')
    const specPath = join(workspace, '.dsh', 'workflows', 'records', 'spec-review', 'auth')
    await mkdir(specPath, { recursive: true })
    await writeFile(
      join(specPath, 'spec.json'),
      `${JSON.stringify({
        definition: 'spec-review',
        rule: 'spec-review',
        change: 'auth',
        phase: 'spec',
        scope: 'whole',
        digest: specDigest,
        verdict: 'PASS',
        findings: [],
        target: { provider: 'codex-subagent' },
        time: '2026-11-30T10:00:00.000Z',
      })}\n`,
      'utf8',
    )
    const recordPath = join(
      workspace,
      '.dsh',
      'workflows',
      'records',
      'task-review',
      'auth',
      'tasks',
      `${firstId}.json`,
    )
    await mkdir(join(recordPath, '..'), { recursive: true })
    await writeFile(
      recordPath,
      `${JSON.stringify({
        definition: 'task-review',
        rule: 'task-review',
        change: 'auth',
        phase: 'task',
        scope: 'task',
        taskId: firstId,
        digest: digests[0],
        verdict: 'FINDINGS',
        findings: [
          {
            severity: 'P1',
            class: 'missing-test',
            title: 'first unit finding',
            evidence: 'the first unit is settled',
            fix: 'fix it',
          },
        ],
        target: { provider: 'codex-subagent' },
        time: '2026-11-30T10:00:00.000Z',
      })}\n`,
      'utf8',
    )
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
        reviewAutostart: true,
      })
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      // Exactly one reviewer starts: the fresh unit. The matching settled
      // FINDINGS unit stays due and is named by the explicit retry steer.
      await host.waitForActivation(1)
      // A reviewer starts for the fresh unit, and the matching FINDINGS record
      // stays authoritative (never replaced by this close).
      expect(host.digests.length).toBeGreaterThanOrEqual(1)
      expect(host.steers.every((text) => !text.includes('start a fresh round'))).toBe(true)
      host.releases[0]?.()
      const stored = JSON.parse(await readFile(recordPath, 'utf8')) as { verdict: string }
      expect(stored.verdict).toBe('FINDINGS')
    } finally {
      for (const release of host.releases) release()
    }
  }, 300_000)

  it('refuses a fresh whole-scope review close with its explicit start when autostart is off', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    await recordInvolvement(workspace, 'session-1', 'auth')
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
        reviewAutostart: false,
      })
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      // No reviewer starts, and the close names the explicit whole-spec start
      // instead of closing with the unit unstarted.
      expect(host.digests).toHaveLength(0)
      const steers = host.steers.join('\n')
      expect(steers).toContain('definitionId: "spec-review"')
      expect(steers).toContain('is due and has not started')
    } finally {
      for (const release of host.releases) release()
    }
  }, 300_000)

  it('reconciles a parked run from its matching stored verdict with autostart off', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    await recordInvolvement(workspace, 'session-1', 'auth')
    const digest = await currentSpecDigest(workspace, 'auth')
    if (digest === undefined) throw new Error('the spec digest is missing')
    const recordPath = join(workspace, '.dsh', 'workflows', 'records', 'spec-review', 'auth')
    await mkdir(recordPath, { recursive: true })
    await writeFile(
      join(recordPath, 'spec.json'),
      `${JSON.stringify({
        definition: 'spec-review',
        rule: 'spec-review',
        change: 'auth',
        phase: 'spec',
        scope: 'whole',
        digest,
        verdict: 'FINDINGS',
        findings: [
          {
            severity: 'P1',
            class: 'state-persistence',
            title: 'stored finding',
            evidence: 'the stored evidence',
            fix: 'fix it',
          },
        ],
        target: { provider: 'codex-subagent' },
        time: '2026-11-30T10:00:00.000Z',
      })}\n`,
      'utf8',
    )
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
        reviewAutostart: false,
      })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const run = createRun({
        definition: 'spec-review',
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace,
        context: { name: 'auth' },
        steps: ['review'],
        now: 1_000,
      })
      await writeRun(workspace, run, auth)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      // The stored round is reconciled before the guard: the parked step settles
      // from its matching FINDINGS record without any reviewer.
      expect(host.digests).toHaveLength(0)
      const stored = await readAuthenticatedRun(workspace, run.id, auth)
      const review = stored?.steps[0]
      expect(review?.state).toBe('blocked')
      expect(review?.evidence).toMatchObject({ kind: 'record' })
      expect(review?.settlement).toMatchObject({ verdict: 'FINDINGS', findings: 1 })
    } finally {
      for (const release of host.releases) release()
    }
  }, 300_000)

  it('renders per-task due commands for an oversized section', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const tasks = Array.from(
      { length: 250 },
      (_unused, index) => `- [x] 1.${String(index + 1)} Task ${String(index + 1)}`,
    ).join('\n')
    await writeFile(
      join(workspace, 'openspec/changes/auth/tasks.md'),
      `# Tasks\n\n## 1. Engine\n\n${tasks}\n`,
      'utf8',
    )
    await recordInvolvement(workspace, 'session-1', 'auth')
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
        reviewAutostart: false,
      })
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      const route = host.routes.find((entry) => entry.path === LIVE_REVIEWS_ROUTE)
      if (route === undefined) throw new Error('the live review route is missing')
      const feed = (await (
        await route.fetch(new Request(`http://localhost${LIVE_REVIEWS_ROUTE}?session=session-1`))
      ).json()) as { due?: ReadonlyArray<Record<string, unknown>> }
      const rows = (feed.due ?? []).filter((entry) => entry.definition === 'task-review')
      // The oversized section falls back to per-task rows with task selectors.
      expect(rows.length).toBeGreaterThan(1)
      for (const row of rows) {
        expect(String(row.command)).toContain('task: "')
        expect(String(row.command)).not.toContain('section: "')
      }
    } finally {
      for (const release of host.releases) release()
    }
  }, 300_000)

  it('keeps a due lane and names it when the plan becomes unreadable', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    // One checked task in a section: the lane is due while the list stays open.
    await writeFile(
      join(workspace, 'openspec/changes/auth/tasks.md'),
      '## 1. Lane\n\n- [x] 1.1 Task\n- [ ] 1.2 Next\n',
      'utf8',
    )
    await recordInvolvement(workspace, 'session-1', 'auth')
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
        reviewAutostart: false,
      })
      const route = host.routes.find((entry) => entry.path === LIVE_REVIEWS_ROUTE)
      if (route === undefined) throw new Error('the live review route is missing')
      const readFeed = async (): Promise<{ due?: ReadonlyArray<Record<string, unknown>> }> =>
        (await (
          await route.fetch(new Request(`http://localhost${LIVE_REVIEWS_ROUTE}?session=session-1`))
        ).json()) as { due?: ReadonlyArray<Record<string, unknown>> }
      const taskRow = async (): Promise<Record<string, unknown> | undefined> =>
        (await readFeed()).due?.find((entry) => entry.change === 'auth' && entry.unit === 'tasks')
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      expect(host.digests).toHaveLength(0)
      expect(String((await taskRow())?.command)).toContain(
        `section: ${JSON.stringify(sectionSelector('1'))}`,
      )
      // The plan becomes unreadable. A current whole-spec PASS keeps the spec
      // gate silent, so the failed lane evaluation is the obligation under test.
      await rm(join(workspace, 'openspec/changes/auth/tasks.md'))
      const digest = await currentSpecDigest(workspace, 'auth')
      if (digest === undefined) throw new Error('the spec digest is missing')
      const recordPath = join(workspace, '.dsh', 'workflows', 'records', 'spec-review', 'auth')
      await mkdir(recordPath, { recursive: true })
      await writeFile(
        join(recordPath, 'spec.json'),
        `${JSON.stringify({
          definition: 'spec-review',
          rule: 'spec-review',
          change: 'auth',
          phase: 'spec',
          scope: 'whole',
          digest,
          verdict: 'PASS',
          findings: [],
          target: { provider: 'codex-subagent' },
          time: '2026-11-30T10:00:00.000Z',
        })}\n`,
        'utf8',
      )
      host.steers.length = 0
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
      // The failed evaluation keeps the lane row and the refusal names it; the
      // close must never refuse with nothing while a lane is known due.
      const steers = host.steers.join('\n')
      expect(steers).toContain('could not be re-evaluated')
      expect(steers).toContain('1 due unit(s) remain')
      expect(String((await taskRow())?.command)).toContain(
        `section: ${JSON.stringify(sectionSelector('1'))}`,
      )
      expect(host.digests).toHaveLength(0)
    } finally {
      for (const release of host.releases) release()
    }
  }, 300_000)

  it('keeps a due lane observation across an unchanged close', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    await writeFile(
      join(workspace, 'openspec/changes/auth/tasks.md'),
      '## 1. Lane\n\n- [x] 1.1 Task\n- [ ] 1.2 Next\n',
      'utf8',
    )
    await recordInvolvement(workspace, 'session-1', 'auth')
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
        reviewAutostart: false,
      })
      const route = host.routes.find((entry) => entry.path === LIVE_REVIEWS_ROUTE)
      if (route === undefined) throw new Error('the live review route is missing')
      const taskRow = async (): Promise<Record<string, unknown> | undefined> => {
        const response = await route.fetch(
          new Request(`http://localhost${LIVE_REVIEWS_ROUTE}?session=session-1`),
        )
        const feed = (await response.json()) as { due?: ReadonlyArray<Record<string, unknown>> }
        return feed.due?.find((entry) => entry.change === 'auth' && entry.unit === 'tasks')
      }
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      const first = await taskRow()
      expect(first?.since).toBeTypeOf('string')
      // An unchanged obligation keeps its first observation, so the owner's
      // dismissal signature survives the next close.
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
      const second = await taskRow()
      expect(second?.since).toBe(first?.since)
      expect(second?.command).toBe(first?.command)
      expect(host.digests).toHaveLength(0)
    } finally {
      for (const release of host.releases) release()
    }
  }, 300_000)

  it('retires a due row for a case-only renamed change', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    await writeFile(
      join(workspace, 'openspec/changes/auth/tasks.md'),
      '## 1. Lane\n\n- [x] 1.1 Task\n- [ ] 1.2 Next\n',
      'utf8',
    )
    await recordInvolvement(workspace, 'session-1', 'auth')
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
        reviewAutostart: false,
      })
      const route = host.routes.find((entry) => entry.path === LIVE_REVIEWS_ROUTE)
      if (route === undefined) throw new Error('the live review route is missing')
      const authRow = async (): Promise<Record<string, unknown> | undefined> => {
        const response = await route.fetch(
          new Request(`http://localhost${LIVE_REVIEWS_ROUTE}?session=session-1`),
        )
        const feed = (await response.json()) as { due?: ReadonlyArray<Record<string, unknown>> }
        return feed.due?.find((entry) => entry.change === 'auth' && entry.unit === 'tasks')
      }
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      expect(await authRow()).toBeDefined()
      // A case-only rename is the same directory to the filesystem but a new
      // exact name to the listing: the old name's obligation is retired, and the
      // evaluation must not re-record it.
      const changes = join(workspace, 'openspec', 'changes')
      await rename(join(changes, 'auth'), join(changes, 'auth-renaming'))
      await rename(join(changes, 'auth-renaming'), join(changes, 'AUTH'))
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
      expect(await authRow()).toBeUndefined()
    } finally {
      for (const release of host.releases) release()
    }
  }, 300_000)

  it('leaves a watcher-dispatched lane due without a reviewer when autostart is off', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    await recordInvolvement(workspace, 'session-1', 'auth')
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
        reviewAutostart: false,
      })
      // A live turn is what lets a watcher observation bind its cancellation.
      await host.emit(
        'agent/pre-step',
        {
          agent: host.agent,
          turn: 1,
          step: 1,
          messages: [],
          signal: new AbortController().signal,
          modelSelection: { provider: 'p', model: 'm' },
        },
        async () => ({ kind: 'continue' }),
      )
      const isAuthWatch = (target: string): boolean =>
        target.replaceAll('\\', '/').endsWith('openspec/changes/auth')
      await host.watches.wait((event) => isAuthWatch(event.target))
      // A real change event for a newly checked task, delivered by the watcher.
      await writeFile(join(workspace, 'openspec/changes/auth/tasks.md'), '- [x] 1.1 Task\n', 'utf8')
      const journalCount = host.signals.journals.values().length
      for (const trigger of host.watchTriggers.filter((entry) => isAuthWatch(entry.target))) {
        trigger.changed()
      }
      const route = host.routes.find((entry) => entry.path === LIVE_REVIEWS_ROUTE)
      if (route === undefined) throw new Error('the live review route is missing')
      const readDue = async (): Promise<ReadonlyArray<Record<string, unknown>>> => {
        const feed = (await (
          await route.fetch(new Request(`http://localhost${LIVE_REVIEWS_ROUTE}?sessions=session-1`))
        ).json()) as { due?: ReadonlyArray<Record<string, unknown>> }
        return feed.due ?? []
      }
      await host.signals.waitForJournal((event) => event.workspace === workspace, journalCount + 1)
      expect((await readDue()).some((entry) => entry.unit === 'tasks')).toBe(true)
      // The disabled watcher dispatch persisted the obligation and started no
      // reviewer; the explicit start is the one that runs.
      expect(host.digests).toHaveLength(0)
      const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as
        | {
            execute: (
              args: Record<string, unknown>,
              context: { agent: unknown; signal?: AbortSignal },
            ) => Promise<{ text?: string }>
          }
        | undefined
      await tool?.execute(
        { action: 'start', definitionId: 'task-review', change: 'auth', task: taskIdOf('Task') },
        { agent: host.agent, signal: new AbortController().signal },
      )
      await host.waitForActivation(1)
    } finally {
      for (const release of host.releases) release()
    }
  }, 300_000)

  it('reports the live row on the next poll without another lifecycle event', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    await writeFile(
      join(workspace, 'openspec/changes/auth/tasks.md'),
      '## 1. Lane\n\n- [x] 1.1 Task\n',
      'utf8',
    )
    await seedIntegrationReadiness(workspace)
    await recordInvolvement(workspace, 'session-1', 'auth')
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
        reviewAutostart: false,
      })
      const route = host.routes.find((entry) => entry.path === LIVE_REVIEWS_ROUTE)
      if (route === undefined) throw new Error('the live review route is missing')
      const read = async (): Promise<{
        live: ReadonlyArray<Record<string, unknown>>
        due?: ReadonlyArray<Record<string, unknown>>
      }> =>
        (await (
          await route.fetch(new Request(`http://localhost${LIVE_REVIEWS_ROUTE}?sessions=session-1`))
        ).json()) as { live: ReadonlyArray<Record<string, unknown>> } & {
          due?: ReadonlyArray<Record<string, unknown>>
        }
      const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as
        | {
            execute: (
              args: Record<string, unknown>,
              context: { agent: unknown; signal?: AbortSignal },
            ) => Promise<{ text?: string }>
          }
        | undefined
      await tool?.execute(
        { action: 'start', definitionId: 'integration-review', change: 'auth' },
        { agent: host.agent, signal: new AbortController().signal },
      )
      await host.waitForActivation(1)
      // The reviewer stays pending; one poll must already show the live row and
      // no stale due row, before any further close or trigger.
      let feed: Awaited<ReturnType<typeof read>> = { live: [], due: [] }
      const deadline = Date.now() + 120_000
      while (
        feed.live.filter((entry) => entry.unit === 'integration').length === 0 &&
        Date.now() < deadline
      ) {
        feed = await read()
        if (feed.live.filter((entry) => entry.unit === 'integration').length === 0) {
          await new Promise((resolve) => setTimeout(resolve, 25))
        }
      }
      expect(feed.live.filter((entry) => entry.unit === 'integration')).toHaveLength(1)
      expect((feed.due ?? []).filter((entry) => entry.unit === 'integration')).toHaveLength(0)
    } finally {
      for (const release of host.releases) release()
    }
  }, 300_000)

  it('keeps a scoped integration obligation due while an earlier round reviews another worktree', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await ownedWorkspace()
    await seedIntegrationReadiness(workspace)
    await recordInvolvement(workspace, 'session-1', 'auth')
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
        reviewAutostart: false,
      })
      const route = host.routes.find((entry) => entry.path === LIVE_REVIEWS_ROUTE)
      if (route === undefined) throw new Error('the live review route is missing')
      interface FeedBody {
        readonly live: ReadonlyArray<Record<string, unknown>>
        readonly settled: ReadonlyArray<Record<string, unknown>>
        readonly due?: ReadonlyArray<Record<string, unknown>>
      }
      const readFeed = async (): Promise<FeedBody> =>
        (await (
          await route.fetch(new Request(`http://localhost${LIVE_REVIEWS_ROUTE}?sessions=session-1`))
        ).json()) as FeedBody
      const dueIntegration = (feed: FeedBody): Record<string, unknown> | undefined =>
        feed.due?.find((entry) => entry.definition === 'integration-review')
      // The first close records the integration obligation at its gate digest.
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      await host.signals.waitForJournal(
        (event) => event.workspace === workspace && event.record.kind === 'agent/turn-stopping',
        1,
      )
      expect(dueIntegration(await readFeed())).toBeDefined()
      const firstDigest = await currentScopedWholeDigest(workspace)
      expect(dueIntegration(await readFeed())?.digest).toBe(firstDigest)
      const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as
        | {
            execute: (
              args: Record<string, unknown>,
              context: { agent: unknown; signal?: AbortSignal },
            ) => Promise<{ text?: string }>
          }
        | undefined
      await tool?.execute(
        { action: 'start', definitionId: 'integration-review', change: 'auth' },
        { agent: host.agent, signal: new AbortController().signal },
      )
      await host.waitForActivation(1)
      // The owned code moves while that round is live: the new obligation is a
      // different scoped identity, so the old row is not its coverage.
      await writeFile(join(workspace, 'src', 'engine.ts'), 'export const engine = 2\n', 'utf8')
      const movedDigest = await currentScopedWholeDigest(workspace)
      expect(movedDigest).not.toBe(firstDigest)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
      await host.signals.waitForJournal(
        (event) => event.workspace === workspace && event.record.kind === 'agent/turn-stopping',
        2,
      )
      const movedFeed = await readFeed()
      expect(movedFeed.live.some((entry) => entry.unit === 'integration')).toBe(true)
      expect(dueIntegration(movedFeed)?.digest).toBe(movedDigest)
      // The old round settles PASS at its own worktree; the moved obligation is
      // still due and still names its explicit start.
      host.releases[0]?.()
      const recordPath = join(
        workspace,
        '.dsh',
        'workflows',
        'records',
        'integration-review',
        'auth',
        'integration.json',
      )
      await waitForFileContent(recordPath, (text) => {
        if (text === undefined) return false
        try {
          return (JSON.parse(text) as { verdict?: string }).verdict === 'PASS'
        } catch {
          return false
        }
      })
      await waitForSignal(async () =>
        (await readFeed()).settled.some(
          (entry) => entry.unit === 'integration' && entry.verdict === 'PASS',
        ),
      )
      const after = await readFeed()
      expect(
        after.settled.some((entry) => entry.unit === 'integration' && entry.verdict === 'PASS'),
      ).toBe(true)
      expect(dueIntegration(after)?.digest).toBe(movedDigest)
      expect(String(dueIntegration(after)?.command)).toContain('definitionId: "integration-review"')
    } finally {
      for (const release of host.releases) release()
    }
  }, 300_000)

  it('serves no spurious scoped integration row after a restart', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await ownedWorkspace()
    const specDigest = await currentSpecDigest(workspace, 'auth')
    if (specDigest === undefined) throw new Error('the change digest is missing')
    await seedWholePass(workspace, 'spec-review', 'spec', specDigest)
    await recordInvolvement(workspace, 'session-1', 'auth')
    const host = delayedReviewHost(workspace, 'PASS')
    const readDue = async (
      target: DelayedReviewHost,
    ): Promise<ReadonlyArray<Record<string, unknown>>> => {
      const route = target.routes.find((entry) => entry.path === LIVE_REVIEWS_ROUTE)
      if (route === undefined) throw new Error('the live review route is missing')
      const feed = (await (
        await route.fetch(new Request(`http://localhost${LIVE_REVIEWS_ROUTE}?sessions=session-1`))
      ).json()) as { due?: ReadonlyArray<Record<string, unknown>> }
      return feed.due ?? []
    }
    try {
      apply(host.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
        reviewAutostart: false,
      })
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      await host.signals.waitForJournal(
        (event) => event.workspace === workspace && event.record.kind === 'agent/turn-stopping',
        1,
      )
      expect((await readDue(host)).some((entry) => entry.definition === 'integration-review')).toBe(
        true,
      )
      // A file outside the lane's owned paths moves only the full worktree; the
      // review then binds the unchanged scoped digest.
      await writeFile(join(workspace, 'README.md'), 'unrelated notes\n', 'utf8')
      const full = await currentFullWholeDigest(workspace)
      const scoped = await currentScopedWholeDigest(workspace)
      await seedWholePass(workspace, 'integration-review', 'integration', full, scoped)
      // The due rows are durable before the restart; wait for their write.
      const duePath = join(workspace, '.dsh', 'workflows', 'due.json')
      await waitForFileContent(duePath, (text) => text?.includes('integration-review') === true)
      const restarted = delayedReviewHost(workspace, 'PASS')
      try {
        apply(restarted.ctx as never, {
          reviewers: { codex: { provider: 'codex-subagent' } },
          reviewAutostart: false,
        })
        const restored = await readDue(restarted)
        expect(restored.find((entry) => entry.definition === 'integration-review')).toBeUndefined()
      } finally {
        for (const release of restarted.releases) release()
      }
    } finally {
      for (const release of host.releases) release()
    }
  }, 300_000)

  it('restores every outstanding obligation on the first read after a restart', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    // A complete plan with one unapproved checked task: the lane, the whole-spec
    // and the integration reviews are all outstanding when the host starts.
    await writeFile(
      join(workspace, 'openspec/changes/auth/tasks.md'),
      '## 1. Lane\n\n- [x] 1.1 Task\n',
      'utf8',
    )
    await recordInvolvement(workspace, 'session-1', 'auth')
    const readDue = async (
      target: DelayedReviewHost,
      session: string,
    ): Promise<ReadonlyArray<Record<string, unknown>>> => {
      const route = target.routes.find((entry) => entry.path === LIVE_REVIEWS_ROUTE)
      if (route === undefined) throw new Error('the live review route is missing')
      const response = await route.fetch(
        new Request(`http://localhost${LIVE_REVIEWS_ROUTE}?sessions=${session}`),
      )
      const feed = (await response.json()) as { due?: ReadonlyArray<Record<string, unknown>> }
      return feed.due ?? []
    }
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
        reviewAutostart: false,
      })
      // A real disabled close records and persists the lane, whole-spec and
      // integration obligations for their observing session.
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      const due = await readDue(host, 'session-1')
      expect(due.find((entry) => entry.unit === 'tasks' && entry.change === 'auth')).toBeDefined()
      expect(due.find((entry) => entry.definition === 'spec-review')).toBeDefined()
      const integration = due.find(
        (entry) => entry.definition === 'integration-review' && entry.change === 'auth',
      )
      expect(integration?.unit).toBe('integration')
      expect(String(integration?.command)).toContain('definitionId: "integration-review"')
      expect(host.digests).toHaveLength(0)
      // The durable due cache must land before restarting the host. A second
      // session that only shares the involvement never observed these
      // obligations; after the restart it must not inherit them.
      const duePath = join(workspace, '.dsh', 'workflows', 'due.json')
      await waitForFileContent(duePath, (text) => text?.includes('integration-review') === true)
      await recordInvolvement(workspace, 'session-2', 'auth')
      const restarted = delayedReviewHost(workspace, 'PASS')
      try {
        apply(restarted.ctx as never, {
          reviewers: { codex: { provider: 'codex-subagent' } },
          reviewAutostart: false,
        })
        const restored = await readDue(restarted, 'session-1')
        expect(restored.find((entry) => entry.definition === 'integration-review')).toBeDefined()
        expect(await readDue(restarted, 'session-2')).toEqual([])
        expect(restarted.digests).toHaveLength(0)
      } finally {
        for (const release of restarted.releases) release()
      }
    } finally {
      for (const release of host.releases) release()
    }
  }, 300_000)
})

describe('review-cycle reservation timestamps', { timeout: 300_000 }, () => {
  it('records the tool request arrival before a delayed definitions load', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await ownedWorkspace()
    const definition = reviewDefinition()
    const host = delayedReviewHost(workspace, 'PASS')
    let unregister: (() => void) | undefined
    let releaseDefinitions: (() => void) | undefined
    const definitionsGate = new Promise<void>((resolve) => {
      releaseDefinitions = resolve
    })
    let definitionsEntered: (() => void) | undefined
    const definitionsLoadStarted = new Promise<void>((resolve) => {
      definitionsEntered = resolve
    })
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      await recordInvolvement(workspace, 'session-1', 'auth')
      const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as
        | {
            execute: (
              args: Record<string, unknown>,
              context: { agent: unknown; signal?: AbortSignal },
            ) => Promise<{ text?: string }>
          }
        | undefined
      // Finish the boot definitions load before arming the controlled delay.
      await tool?.execute(
        { action: 'list' },
        { agent: host.agent, signal: new AbortController().signal },
      )
      unregister = registerTestDefinition({
        source: 'workflows-test',
        definitions: [definition],
      })
      latencyTestHooks.definitionsGate = definitionsGate
      latencyTestHooks.onDefinitionsLoad = () => definitionsEntered?.()
      const enteredAt = Date.now()
      if (tool === undefined) throw new Error('the workflows tool was not registered')
      const pending = tool.execute(
        { action: 'start', definitionId: definition.id, change: 'auth' },
        { agent: host.agent, signal: new AbortController().signal },
      )
      await definitionsLoadStarted
      await new Promise((resolve) => setTimeout(resolve, 70))
      releaseDefinitions?.()
      const started = await acceptMutation(host, pending)
      const runId = started.runId
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const phases = (await readAuthenticatedRun(workspace, runId, auth))?.steps.find(
        (step) => step.id === 'review',
      )?.phases
      expect(phases?.requestedAt).toBeGreaterThanOrEqual(enteredAt)
      expect((phases?.requestedAt ?? 0) - enteredAt).toBeLessThan(40)
      expect((phases?.admittedAt ?? 0) - (phases?.requestedAt ?? 0)).toBeGreaterThanOrEqual(50)
      expect(await waitUntilBounded(() => host.releases.length === 1, 30_000)).toBe(true)
    } finally {
      latencyTestHooks.definitionsGate = undefined
      latencyTestHooks.onDefinitionsLoad = undefined
      for (const release of host.releases) release()
      unregister?.()
    }
  }, 300_000)

  it('records an automatic event request before waiting behind a queued event', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const host = delayedReviewHost(workspace, 'PASS')
    let unregister: (() => void) | undefined
    let releaseDefinitions: (() => void) | undefined
    const definitionsGate = new Promise<void>((resolve) => {
      releaseDefinitions = resolve
    })
    let definitionsEntered: (() => void) | undefined
    const definitionsLoadStarted = new Promise<void>((resolve) => {
      definitionsEntered = resolve
    })
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      await recordInvolvement(workspace, 'session-1', 'auth')
      const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as
        | {
            execute: (
              args: Record<string, unknown>,
              context: { agent: unknown; signal?: AbortSignal },
            ) => Promise<{ text?: string }>
          }
        | undefined
      await tool?.execute(
        { action: 'list' },
        { agent: host.agent, signal: new AbortController().signal },
      )
      const firstRegistration = registerTestDefinition({
        source: 'workflows-test',
        definitions: [reviewDefinition()],
      })
      await host.emit(
        'agent/pre-step',
        {
          agent: host.agent,
          turn: 1,
          step: 1,
          messages: [],
          signal: new AbortController().signal,
          modelSelection: { provider: 'p', model: 'm' },
        },
        async () => ({ kind: 'continue' }),
      )
      firstRegistration()
      unregister = registerTestDefinition({
        source: 'workflows-test',
        definitions: [reviewDefinition()],
      })
      const isAuthWatch = (target: string): boolean =>
        target.replaceAll('\\', '/').endsWith('openspec/changes/auth')
      await host.watches.wait((event) => isAuthWatch(event.target))
      latencyTestHooks.definitionsGate = definitionsGate
      latencyTestHooks.onDefinitionsLoad = () => definitionsEntered?.()
      const firstEvent = host.emit(
        'agent/pre-step',
        {
          agent: host.agent,
          turn: 2,
          step: 1,
          messages: [],
          signal: new AbortController().signal,
          modelSelection: { provider: 'p', model: 'm' },
        },
        async () => ({ kind: 'continue' }),
      )
      await definitionsLoadStarted
      await writeFile(join(workspace, 'openspec/changes/auth/tasks.md'), '- [x] 1.1 Task\n', 'utf8')
      for (const trigger of host.watchTriggers.filter((entry) => isAuthWatch(entry.target))) {
        trigger.changed()
      }
      await new Promise((resolve) => setTimeout(resolve, 500))
      const releasedAt = Date.now()
      releaseDefinitions?.()
      await firstEvent
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const taskReviewRun = async (): Promise<
        Awaited<ReturnType<typeof listAuthenticatedRuns>>[number] | undefined
      > =>
        (await listAuthenticatedRuns(workspace, auth)).find(
          (entry) => entry.definition.id === 'task-review',
        )
      expect(
        await waitUntilBounded(async () => {
          const entry = await taskReviewRun()
          const phases = entry?.steps.find((step) => step.id === 'review')?.phases
          return phases?.requestedAt !== undefined && phases.admittedAt !== undefined
        }),
      ).toBe(true)
      const run = await taskReviewRun()
      const phases = run?.steps.find((step) => step.id === 'review')?.phases
      expect(phases?.requestedAt).toBeTypeOf('number')
      expect(phases?.requestedAt ?? Number.POSITIVE_INFINITY).toBeLessThan(releasedAt - 100)
      expect(phases?.admittedAt).toBeTypeOf('number')
    } finally {
      latencyTestHooks.definitionsGate = undefined
      latencyTestHooks.onDefinitionsLoad = undefined
      for (const release of host.releases) release()
      unregister?.()
    }
  }, 300_000)

  it('records the request before admission and keeps the winner on a duplicate', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await ownedWorkspace()
    // The high-risk confirmation makes a controlled delay between the tool
    // request and the Host admission, so the measured interval must include it.
    const raw = JSON.parse(JSON.stringify(reviewDefinition())) as {
      settings: Record<string, unknown>
    }
    raw.settings.risk = 'high'
    const definition = validateDefinition(raw)
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS', [], { askDelayMs: 60 })
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as
        | {
            execute: (
              args: Record<string, unknown>,
              context: { agent: unknown; signal?: AbortSignal },
            ) => Promise<{ text?: string }>
          }
        | undefined
      if (tool === undefined) throw new Error('the workflows tool was not registered')
      const started = await acceptMutation(
        host,
        tool.execute(
          { action: 'start', definitionId: definition.id, change: 'auth' },
          { agent: host.agent, signal: new AbortController().signal },
        ),
      )
      const runId = started.runId
      const phasesOf = async (): Promise<Record<string, number | undefined> | undefined> =>
        (await readAuthenticatedRun(workspace, runId, auth))?.steps.find(
          (step) => step.id === 'review',
        )?.phases
      const first = await phasesOf()
      expect(first?.requestedAt).toBeTypeOf('number')
      expect(first?.admittedAt).toBeTypeOf('number')
      expect((first?.admittedAt ?? 0) - (first?.requestedAt ?? 0)).toBeGreaterThanOrEqual(40)

      // A duplicate start joins the winner and preserves its established facts.
      const duplicate = await acceptMutation(
        host,
        tool.execute(
          { action: 'start', definitionId: definition.id, change: 'auth' },
          { agent: host.agent, signal: new AbortController().signal },
        ),
      )
      expect(duplicate.runId).toBe(runId)
      expect(duplicate.requestId).not.toBe(started.requestId)
      expect(await phasesOf()).toEqual(first)
      expect(await readAuthenticatedRun(workspace, runId, auth)).toBeDefined()
    } finally {
      for (const release of host.releases) release()
      unregister()
    }
  }, 300_000)

  it('records preparation, confirmed activation, verdict, and settlement on the run', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await ownedWorkspace()
    const definition = reviewDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as
        | {
            execute: (
              args: Record<string, unknown>,
              context: { agent: unknown; signal?: AbortSignal },
            ) => Promise<{ text?: string }>
          }
        | undefined
      if (tool === undefined) throw new Error('the workflows tool was not registered')
      const started = await acceptMutation(
        host,
        tool.execute(
          { action: 'start', definitionId: definition.id, change: 'auth' },
          { agent: host.agent, signal: new AbortController().signal },
        ),
      )
      const runId = started.runId
      const reviewStep = async (): Promise<
        { phases?: Record<string, number | undefined>; reviewMode?: string } | undefined
      > =>
        (await readAuthenticatedRun(workspace, runId, auth))?.steps.find(
          (step) => step.id === 'review',
        )
      await host.signals.waitForRun(
        (event) =>
          event.run.id === runId &&
          event.run.steps.find((step) => step.id === 'review')?.phases?.activationAt !== undefined,
      )
      const live = await reviewStep()
      // The mode is visible before the verdict; every boundary precedes the next.
      expect(live?.reviewMode).toMatch(/snapshot|live/u)
      expect(live?.phases?.requestedAt).toBeTypeOf('number')
      expect(live?.phases?.admittedAt).toBeTypeOf('number')
      expect(live?.phases?.snapshotPreparedAt).toBeTypeOf('number')
      expect(live?.phases?.activationAt).toBeTypeOf('number')
      expect(live?.phases?.verdictAt).toBeUndefined()
      expect(live!.phases!.admittedAt!).toBeGreaterThanOrEqual(live!.phases!.requestedAt!)
      expect(live!.phases!.snapshotPreparedAt!).toBeGreaterThanOrEqual(live!.phases!.admittedAt!)
      expect(live!.phases!.activationAt!).toBeGreaterThanOrEqual(live!.phases!.snapshotPreparedAt!)
      host.releases[0]?.()
      await host.signals.waitForRun(
        (event) =>
          event.run.id === runId &&
          event.run.steps.find((step) => step.id === 'review')?.phases?.verdictAt !== undefined &&
          event.run.steps.find((step) => step.id === 'review')?.phases?.settledAt !== undefined,
      )
      const settled = await reviewStep()
      expect(settled?.phases?.verdictAt).toBeTypeOf('number')
      expect(settled?.phases?.settledAt).toBeTypeOf('number')
      expect(settled?.phases?.activationAt).toBe(live?.phases?.activationAt)
      expect(settled?.phases?.snapshotPreparedAt).toBe(live?.phases?.snapshotPreparedAt)
    } finally {
      for (const release of host.releases) release()
      unregister()
    }
  }, 300_000)

  it.each(['session-disposal', 'revision-change'] as const)(
    'does not stamp settledAt when the terminal persist is rejected by %s',
    async (mode) => {
      process.env.DSH_WORKFLOWS_HOST_KEY = KEY
      const workspace = await ownedWorkspace()
      const definition = reviewDefinition()
      const unregister = registerTestDefinition({
        source: 'workflows-test',
        definitions: [definition],
      })
      const host = delayedReviewHost(workspace, 'PASS')
      try {
        apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
        const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
        const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as
          | {
              execute: (
                args: Record<string, unknown>,
                context: { agent: unknown; signal?: AbortSignal },
              ) => Promise<{ text?: string }>
            }
          | undefined
        if (tool === undefined) throw new Error('the workflows tool was not registered')
        const started = await acceptMutation(
          host,
          tool.execute(
            { action: 'start', definitionId: definition.id, change: 'auth' },
            { agent: host.agent, signal: new AbortController().signal },
          ),
        )
        const runId = started.runId
        await host.waitForActivation(1)
        expect(
          await waitUntilBounded(async () => {
            const stored = await readAuthenticatedRun(workspace, runId, auth)
            return (
              stored?.steps.find((step) => step.id === 'review')?.phases?.activationAt !== undefined
            )
          }),
        ).toBe(true)
        const before = await readAuthenticatedRun(workspace, runId, auth)
        if (before === undefined) throw new Error('the started run is missing')
        let releaseWrite: (() => void) | undefined
        const writeGate = new Promise<void>((resolve) => {
          releaseWrite = resolve
        })
        let releaseRead: (() => void) | undefined
        const readGate = new Promise<void>((resolve) => {
          releaseRead = resolve
        })
        let releaseSecondRead: (() => void) | undefined
        const secondReadGate = new Promise<void>((resolve) => {
          releaseSecondRead = resolve
        })
        let secondPausedResolve: (() => void) | undefined
        const secondPaused = new Promise<void>((resolve) => {
          secondPausedResolve = resolve
        })
        if (mode === 'session-disposal') {
          fsFaults.pauseWrite = writeGate
          fsFaults.pauseWriteFor = (path) => path.includes(runId) && path.endsWith('.tmp')
          fsFaults.onWritePaused = () => undefined
        } else {
          let runReads = 0
          fsFaults.pauseRead = readGate
          fsFaults.pauseReadFor = (path) =>
            path.endsWith(`/runs/${runId}.json`) &&
            (new Error().stack ?? '').includes('publishUnlocked')
          fsFaults.onReadPaused = () => {
            runReads += 1
            if (runReads === 1) {
              // Let the wrapper's expected-revision read finish, then pause the
              // guarded persist's own read so the stored revision can move.
              fsFaults.pauseRead = secondReadGate
              fsFaults.onReadPaused = () => secondPausedResolve?.()
              releaseRead?.()
            }
          }
        }
        host.releases[0]?.()
        if (mode === 'session-disposal') {
          expect(await waitUntilBounded(() => fsFaults.pauseWrite === undefined, 10_000)).toBe(true)
          await host.emit('agent/disposed', { agent: host.agent })
          releaseWrite?.()
        } else {
          await secondPaused
          const changedAt = before.updatedAt + 1_000
          await writeRun(workspace, { ...before, updatedAt: changedAt }, auth)
          releaseSecondRead?.()
        }
        expect(
          await waitUntilBounded(
            () => host.signals.reviews.values().some((status) => status.run.id === runId),
            10_000,
          ),
        ).toBe(true)
        const stored = await readAuthenticatedRun(workspace, runId, auth)
        const review = stored?.steps.find((step) => step.id === 'review')
        expect(review?.phases?.settledAt).toBeUndefined()
        if (mode === 'session-disposal') {
          expect(stored?.status).toBe('interrupted')
          expect(review?.state).not.toBe('done')
        } else {
          expect(stored?.updatedAt).toBe(before.updatedAt + 1_000)
          expect(stored?.status).not.toBe('completed')
        }
      } finally {
        fsFaults.pauseWrite = undefined
        fsFaults.pauseWriteFor = undefined
        fsFaults.onWritePaused = undefined
        fsFaults.pauseRead = undefined
        fsFaults.pauseReadFor = undefined
        fsFaults.onReadPaused = undefined
        for (const release of host.releases) release()
        unregister()
      }
    },
    300_000,
  )

  it('settles a pending completion step from the published approval without a model turn', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await ownedWorkspace()
    const definition = completionDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as
        | {
            execute: (
              args: Record<string, unknown>,
              context: { agent: unknown; signal?: AbortSignal },
            ) => Promise<{ text?: string }>
          }
        | undefined
      if (tool === undefined) throw new Error('the workflows tool was not registered')
      const started = await acceptMutation(
        host,
        tool.execute(
          { action: 'start', definitionId: definition.id, change: 'auth' },
          { agent: host.agent, signal: new AbortController().signal },
        ),
      )
      const runId = started.runId
      const runOf = async (): Promise<WorkflowRun | undefined> =>
        readAuthenticatedRun(workspace, runId, auth)
      await host.waitForActivation(1)
      // While the reviewer is held, the completion obligation stays open: the
      // published approval does not exist yet.
      expect((await runOf())?.steps.find((step) => step.id === 'complete-review')?.state).toBe(
        'open',
      )
      host.releases[0]?.()
      await host.signals.waitForRun(
        (event) => event.run.id === runId && event.run.status === 'completed',
      )
      const completed = await runOf()
      const review = completed?.steps.find((step) => step.id === 'review')
      expect(review?.state).toBe('done')
      expect(review?.phases?.verdictAt).toBeTypeOf('number')
      expect(review?.phases?.coverageAt).toBeTypeOf('number')
      expect(review?.phases?.settledAt).toBeTypeOf('number')
      expect(completed?.steps.find((step) => step.id === 'complete-review')?.state).toBe('done')
    } finally {
      for (const release of host.releases) release()
      unregister()
    }
  }, 300_000)

  it('re-evaluates a waiting completion when another publication supplies the last approval', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await ownedWorkspace()
    // A second checked task has no approval yet, so the completion waits.
    const secondText = 'Second task'
    await writeFile(
      join(workspace, 'openspec/changes/auth/tasks.md'),
      `# Tasks\n\n## 1. Engine (lane 1, owns \`src/**\`)\n\n- [x] 1.1 Task\n- [x] 1.2 ${secondText}\n`,
      'utf8',
    )
    execFileSync('git', ['add', '-A'], { cwd: workspace, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'second task'], { cwd: workspace, stdio: 'ignore' })
    const definition = completionDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as
        | {
            execute: (
              args: Record<string, unknown>,
              context: { agent: unknown; signal?: AbortSignal },
            ) => Promise<{ text?: string }>
          }
        | undefined
      const firstTask = taskIdOf('Task')
      if (tool === undefined) throw new Error('the workflows tool was not registered')
      const started = await acceptMutation(
        host,
        tool.execute(
          { action: 'start', definitionId: definition.id, change: 'auth', task: firstTask },
          { agent: host.agent, signal: new AbortController().signal },
        ),
      )
      const runId = started.runId
      await host.waitForActivation(1)
      host.releases[0]?.()
      // The first task's PASS is not enough: the second checked task keeps the
      // completion obligation open without starting another reviewer.
      await host.signals.waitForRun(
        (event) =>
          event.run.id === runId &&
          event.run.steps.find((step) => step.id === 'review')?.state === 'done',
      )
      expect(
        (await readAuthenticatedRun(workspace, runId, auth))?.steps.find(
          (step) => step.id === 'complete-review',
        )?.state,
      ).toBe('open')
      // Another lane publishes the remaining approval; the existing watcher
      // path settles the waiting run without its session taking a turn.
      const reviews = join(workspace, 'openspec', 'changes', 'auth', 'reviews')
      const first = JSON.parse(
        await readFile(join(reviews, `${firstTask}.json`), 'utf8'),
      ) as Record<string, unknown>
      const secondTask = taskIdOf(secondText)
      await writeFile(
        join(reviews, `${secondTask}.json`),
        `${JSON.stringify({ ...first, taskId: secondTask }, null, 2)}\n`,
        'utf8',
      )
      // Trigger the registered watcher once and await the durable completion.
      await host.watches.wait(() => true)
      const completedRun = host.signals.waitForRun(
        (event) => event.run.id === runId && event.run.status === 'completed',
      )
      for (const trigger of host.watchTriggers) trigger.changed()
      await completedRun
      expect((await readAuthenticatedRun(workspace, runId, auth))?.status).toBe('completed')
      expect(host.digests).toHaveLength(1)
    } finally {
      for (const release of host.releases) release()
      unregister()
    }
  }, 300_000)

  it('keeps a live review running when an explicit start repeats before the held reviewer finishes', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await ownedWorkspace()
    const definition = completionDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      const firstTask = taskIdOf('Task')
      // A prior portable PASS exists but no local record was ever written.
      await writeTaskApproval(workspace, firstTask)
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as
        | {
            execute: (
              args: Record<string, unknown>,
              context: { agent: unknown; signal?: AbortSignal },
            ) => Promise<{ text?: string }>
          }
        | undefined
      if (tool === undefined) throw new Error('the workflows tool was not registered')
      const start = async (): Promise<string> =>
        (
          await acceptMutation(
            host,
            tool.execute(
              { action: 'start', definitionId: definition.id, change: 'auth', task: firstTask },
              { agent: host.agent, signal: new AbortController().signal },
            ),
          )
        ).runId
      const runId = await start()
      await host.waitForActivation(1)
      // The repeated start reuses the held live reviewer, never settles its
      // open step from the older portable approval.
      expect(await start()).toBe(runId)
      expect(
        await waitUntilBounded(async () => {
          const stored = await readAuthenticatedRun(workspace, runId, auth)
          return stored?.status === 'completed'
        }, 800),
      ).toBe(false)
      const live = await readAuthenticatedRun(workspace, runId, auth)
      expect(['running', 'blocked']).toContain(live?.status)
      expect(live?.steps.find((step) => step.id === 'review')?.state).not.toBe('done')
      expect(live?.steps.find((step) => step.id === 'complete-review')?.state).toBe('open')
      expect(host.digests).toHaveLength(1)
      host.releases[0]?.()
      await host.signals.waitForRun(
        (event) => event.run.id === runId && event.run.status === 'completed',
      )
      expect((await readAuthenticatedRun(workspace, runId, auth))?.status).toBe('completed')
    } finally {
      for (const release of host.releases) release()
      unregister()
    }
  }, 300_000)

  it('does not complete a waiting run when its stored PASS was replaced by FINDINGS', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await ownedWorkspace()
    const secondText = 'Second task'
    await writeFile(
      join(workspace, 'openspec/changes/auth/tasks.md'),
      `# Tasks\n\n## 1. Engine (lane 1, owns \`src/**\`)\n\n- [x] 1.1 Task\n- [x] 1.2 ${secondText}\n`,
      'utf8',
    )
    execFileSync('git', ['add', '-A'], { cwd: workspace, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'second task'], { cwd: workspace, stdio: 'ignore' })
    const definition = completionDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as
        | {
            execute: (
              args: Record<string, unknown>,
              context: { agent: unknown; signal?: AbortSignal },
            ) => Promise<{ text?: string }>
          }
        | undefined
      const firstTask = taskIdOf('Task')
      if (tool === undefined) throw new Error('the workflows tool was not registered')
      const started = await acceptMutation(
        host,
        tool.execute(
          { action: 'start', definitionId: definition.id, change: 'auth', task: firstTask },
          { agent: host.agent, signal: new AbortController().signal },
        ),
      )
      const runId = started.runId
      await host.waitForActivation(1)
      host.releases[0]?.()
      await host.signals.waitForRun(
        (event) =>
          event.run.id === runId &&
          event.run.steps.find((step) => step.id === 'review')?.state === 'done',
      )
      const accepted = await readAuthenticatedRun(workspace, runId, auth)
      const review = accepted?.steps.find((step) => step.id === 'review')
      if (review?.evidence?.kind !== 'record') throw new Error('the local record is missing')
      if (typeof review.evidence.path !== 'string')
        throw new Error('the local record path is missing')
      const recordPath = join(workspace, review.evidence.path)
      const record = JSON.parse(await readFile(recordPath, 'utf8')) as Record<string, unknown>
      await writeFile(
        recordPath,
        `${JSON.stringify({
          ...record,
          verdict: 'FINDINGS',
          findings: [
            {
              severity: 'P0',
              class: 'state-persistence',
              title: 'the accepted verdict was replaced',
              evidence: 'evidence',
              fix: 'fix',
            },
          ],
        })}\n`,
        'utf8',
      )
      const reviews = join(workspace, 'openspec', 'changes', 'auth', 'reviews')
      const first = JSON.parse(
        await readFile(join(reviews, `${firstTask}.json`), 'utf8'),
      ) as Record<string, unknown>
      const secondTask = taskIdOf(secondText)
      await writeFile(
        join(reviews, `${secondTask}.json`),
        `${JSON.stringify({ ...first, taskId: secondTask }, null, 2)}\n`,
        'utf8',
      )
      await host.watches.wait(() => true)
      for (const trigger of host.watchTriggers) trigger.changed()
      const completedEvents = host.signals.runs
        .values()
        .filter((event) => event.run.id === runId && event.run.status === 'completed')
      expect(await waitUntilBounded(async () => completedEvents.length > 0, 800)).toBe(false)
      const stored = await readAuthenticatedRun(workspace, runId, auth)
      expect(stored?.status).not.toBe('completed')
      expect(stored?.steps.find((step) => step.id === 'complete-review')?.state).toBe('open')
      expect(
        host.signals.runs
          .values()
          .filter((event) => event.run.id === runId && event.run.status === 'completed'),
      ).toHaveLength(0)
    } finally {
      for (const release of host.releases) release()
      unregister()
    }
  }, 300_000)

  it('retries completion after an unrelated run-store change during the approval event', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await ownedWorkspace()
    const secondText = 'Second task'
    await writeFile(
      join(workspace, 'openspec/changes/auth/tasks.md'),
      `# Tasks\n\n## 1. Engine (lane 1, owns \`src/**\`)\n\n- [x] 1.1 Task\n- [x] 1.2 ${secondText}\n`,
      'utf8',
    )
    execFileSync('git', ['add', '-A'], { cwd: workspace, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'second task'], { cwd: workspace, stdio: 'ignore' })
    const definition = completionDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const firstTask = taskIdOf('Task')
      const secondTask = taskIdOf(secondText)
      const waiting = await seedWaitingCompletion(workspace, definition, 'session-waiting')
      const unrelated = createRun({
        definition: { id: definition.id, name: definition.name, version: definition.version },
        trigger: 'turn.stopping',
        session: 'unrelated-session',
        workspace,
        context: { name: 'unrelated' },
        steps: ['review', 'complete-review'],
        now: Date.now(),
      })
      await writeRun(workspace, unrelated, auth)
      let releaseStat: () => void = () => undefined
      const statGate = new Promise<void>((resolve) => {
        releaseStat = resolve
      })
      let paused = false
      let pausedOnce = false
      fsFaults.pauseStat = statGate
      fsFaults.pauseStatFor = (path) => {
        if (pausedOnce) return false
        if (!path.includes('/workflows/runs/') || !path.endsWith('.json')) return false
        if (path.includes(waiting.id) || path.includes(unrelated.id)) {
          pausedOnce = true
          paused = true
          return true
        }
        return false
      }
      await host.watches.wait(() => true)
      await writeTaskApproval(workspace, firstTask, '01')
      await writeTaskApproval(workspace, secondTask, '02')
      for (const trigger of host.watchTriggers) trigger.changed()
      expect(await waitUntilBounded(() => paused, 5_000)).toBe(true)
      // Change the history revision while the completion event is listing runs.
      await writeRun(workspace, { ...unrelated, updatedAt: Date.now() + 1_000 }, auth)
      releaseStat()
      const completedEvent = await host.signals.waitForRun(
        (event) => event.run.id === waiting.id && event.run.status === 'completed',
      )
      expect(completedEvent.run.session).toBe('session-waiting')
      expect((await readAuthenticatedRun(workspace, waiting.id, auth))?.status).toBe('completed')
    } finally {
      fsFaults.pauseStat = undefined
      fsFaults.pauseStatFor = undefined
      for (const release of host.releases) release()
      unregister()
    }
  }, 300_000)

  it('settles both waiting owners once after a parallel publication interrupts recovery', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await ownedWorkspace()
    const secondText = 'Second task'
    const changeDir = join(workspace, 'openspec/changes/auth')
    await writeFile(
      join(changeDir, 'tasks.md'),
      `# Tasks\n\n## 1. Engine (lane 1, owns \`src/**\`)\n\n- [x] 1.1 Task\n- [x] 1.2 ${secondText}\n`,
      'utf8',
    )
    const otherDir = join(workspace, 'openspec/changes/other')
    await mkdir(join(otherDir, 'specs', 'other'), { recursive: true })
    await writeFile(join(otherDir, 'proposal.md'), '# Other proposal\n', 'utf8')
    await writeFile(join(otherDir, 'design.md'), '# Other design\n', 'utf8')
    await writeFile(join(otherDir, 'specs', 'other', 'spec.md'), '# Other spec\n', 'utf8')
    await writeFile(
      join(otherDir, 'tasks.md'),
      '# Tasks\n\n## 1. Other\n\n- [x] 1.1 Other task\n',
      'utf8',
    )
    const git = (...args: string[]): void => {
      execFileSync('git', args, { cwd: workspace, stdio: 'ignore' })
    }
    git('add', '-A')
    git('commit', '-m', 'second task and other change')
    const definition = completionDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    let releaseFirstWrite: () => void = () => undefined
    let releasePublication: () => void = () => undefined
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const firstTask = taskIdOf('Task')
      const secondTask = taskIdOf(secondText)
      const runA = await seedWaitingCompletion(workspace, definition, 'session-a')
      const runB = await seedWaitingCompletion(workspace, definition, 'session-b')
      await host.watches.wait(() => true)
      const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as
        | {
            execute: (
              args: Record<string, unknown>,
              context: { agent: unknown; signal?: AbortSignal },
            ) => Promise<{ text?: string }>
          }
        | undefined
      if (tool === undefined) throw new Error('the workflows tool was not registered')
      const otherStarted = await acceptMutation(
        host,
        tool.execute(
          {
            action: 'start',
            definitionId: definition.id,
            change: 'other',
            task: taskIdOf('Other task'),
          },
          { agent: host.agent, signal: new AbortController().signal },
        ),
      )
      const otherRunId = otherStarted.runId
      await host.waitForActivation(1)
      // Hold the first ordinary coverage write after its rename is durable.
      const firstWriteGate = new Promise<void>((resolve) => {
        releaseFirstWrite = resolve
      })
      let firstPausedId: string | undefined
      fsFaults.pauseRename = firstWriteGate
      fsFaults.pauseRenameFor = (path) => {
        if (!path.endsWith('.json')) return false
        if (path.includes(runA.id)) {
          firstPausedId = runA.id
          return true
        }
        if (path.includes(runB.id)) {
          firstPausedId = runB.id
          return true
        }
        return false
      }
      fsFaults.onRenamePaused = (path) => {
        firstPausedId = path.includes(runA.id) ? runA.id : runB.id
      }
      // Hold the other change's publication in its local record write.
      const publicationGate = new Promise<void>((resolve) => {
        releasePublication = resolve
      })
      let publicationPaused = false
      fsFaults.pauseWrite = publicationGate
      fsFaults.pauseWriteFor = (path) =>
        path.includes('/workflows/records/') && path.includes('/other/')
      fsFaults.onWritePaused = () => {
        publicationPaused = true
      }
      await writeTaskApproval(workspace, firstTask, '01')
      await writeTaskApproval(workspace, secondTask, '02')
      for (const trigger of host.watchTriggers) trigger.changed()
      expect(await waitUntilBounded(() => firstPausedId !== undefined, 5_000)).toBe(true)
      // Start the parallel publication while the first completion is paused
      // just after its coverage write.
      host.releases[0]?.()
      expect(await waitUntilBounded(() => publicationPaused, 5_000)).toBe(true)
      releaseFirstWrite()
      const firstId = firstPausedId as string
      const secondId = firstId === runA.id ? runB.id : runA.id
      expect(
        await waitUntilBounded(async () => {
          const stored = await readAuthenticatedRun(workspace, firstId, auth)
          const step = stored?.steps.find((entry) => entry.id === 'review')
          const coverage = stored?.steps.find((entry) => entry.id === 'complete-review')
          return (
            stored?.status === 'running' &&
            coverage?.state === 'done' &&
            step?.phases?.coverageAt !== undefined &&
            step.phases.settledAt === undefined
          )
        }, 5_000),
      ).toBe(true)
      // The parallel change finishes its publication; both waiting runs must
      // settle themselves once without another approval or close event.
      releasePublication()
      const completedA = await host.signals.waitForRun(
        (event) => event.run.id === runA.id && event.run.status === 'completed',
      )
      const completedB = await host.signals.waitForRun(
        (event) => event.run.id === runB.id && event.run.status === 'completed',
      )
      expect(completedA.run.session).toBe('session-a')
      expect(completedB.run.session).toBe('session-b')
      expect(
        host.signals.runs
          .values()
          .filter((event) => event.run.id === runA.id && event.run.status === 'completed'),
      ).toHaveLength(1)
      expect(
        host.signals.runs
          .values()
          .filter((event) => event.run.id === runB.id && event.run.status === 'completed'),
      ).toHaveLength(1)
      expect((await readAuthenticatedRun(workspace, secondId, auth))?.status).toBe('completed')
      expect((await readAuthenticatedRun(workspace, firstId, auth))?.status).toBe('completed')
      expect(otherRunId).toBeDefined()
    } finally {
      fsFaults.pauseRename = undefined
      fsFaults.pauseRenameFor = undefined
      fsFaults.onRenamePaused = undefined
      fsFaults.pauseWrite = undefined
      fsFaults.pauseWriteFor = undefined
      fsFaults.onWritePaused = undefined
      fsFaults.failWriteFor = undefined
      releaseFirstWrite()
      releasePublication()
      for (const release of host.releases) release()
      unregister()
    }
  }, 300_000)

  it('finishes an intermediate post-coverage run on a second startup without reactivation', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const { workspace, secondText } = await twoTaskWorkspace()
    const definition = completionDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const firstTask = taskIdOf('Task')
    const secondTask = taskIdOf(secondText)
    await writeTaskApproval(workspace, firstTask, '01')
    await writeTaskApproval(workspace, secondTask, '02')
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const seeded = await seedWaitingCompletion(workspace, definition, 'session-interrupted')
    let runWrites = 0
    fsFaults.failWriteFor = (path) => {
      if (!path.includes(seeded.id) || !path.endsWith('.tmp')) return false
      runWrites += 1
      return runWrites === 3
    }
    const host1 = delayedReviewHost(workspace, 'PASS')
    const host2 = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host1.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      expect(
        await waitUntilBounded(async () => {
          const stored = await readAuthenticatedRun(workspace, seeded.id, auth)
          const review = stored?.steps.find((step) => step.id === 'review')
          const coverage = stored?.steps.find((step) => step.id === 'complete-review')
          return (
            runWrites >= 3 &&
            stored?.status === 'running' &&
            coverage?.state === 'done' &&
            review?.phases?.coverageAt !== undefined &&
            review.phases.settledAt === undefined
          )
        }, 8_000),
      ).toBe(true)
      expect(
        host1.signals.runs
          .values()
          .filter((event) => event.run.id === seeded.id && event.run.status === 'completed'),
      ).toHaveLength(0)
      fsFaults.failWriteFor = undefined
      const completedOnRestart = host2.signals.waitForRun(
        (event) => event.run.id === seeded.id && event.run.status === 'completed',
      )
      apply(host2.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      await completedOnRestart
      const settled = await readAuthenticatedRun(workspace, seeded.id, auth)
      expect(settled?.status).toBe('completed')
      expect(settled?.session).toBe('session-interrupted')
      expect(settled?.steps.map((step) => step.state)).toEqual(['done', 'done'])
      expect(settled?.steps.find((step) => step.id === 'review')?.phases?.settledAt).toBeTypeOf(
        'number',
      )
      expect(host2.digests).toEqual([])
    } finally {
      fsFaults.failWriteFor = undefined
      for (const release of host1.releases) release()
      for (const release of host2.releases) release()
      unregister()
    }
  }, 300_000)

  it('completes an interrupted task review on load when the missing approval arrives between loads', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const { workspace, secondText } = await twoTaskWorkspace()
    const definition = completionDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const firstTask = taskIdOf('Task')
    const secondTask = taskIdOf(secondText)
    await writeTaskApproval(workspace, firstTask, '01')
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const seeded = await seedWaitingCompletion(workspace, definition, 'session-load')
    await writeRun(workspace, setRunStatus(seeded, 'interrupted', Date.now()), auth)
    const host1 = delayedReviewHost(workspace, 'PASS')
    const host2 = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host1.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      await host1.watches.wait(() => true)
      await new Promise((resolve) => setTimeout(resolve, 250))
      const stillInterrupted = await readAuthenticatedRun(workspace, seeded.id, auth)
      expect(stillInterrupted?.status).toBe('interrupted')
      expect(
        stillInterrupted?.steps.find((step) => step.id === 'review')?.phases?.coverageAt,
      ).toBeUndefined()
      await writeTaskApproval(workspace, secondTask, '02')
      const completedOnLoad = host2.signals.waitForRun(
        (event) => event.run.id === seeded.id && event.run.status === 'completed',
      )
      apply(host2.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      await completedOnLoad
      const settled = await readAuthenticatedRun(workspace, seeded.id, auth)
      expect(settled?.status).toBe('completed')
      expect(settled?.session).toBe('session-load')
      expect(settled?.steps.map((step) => step.state)).toEqual(['done', 'done'])
      expect(host2.digests).toEqual([])
    } finally {
      for (const release of host1.releases) release()
      for (const release of host2.releases) release()
      unregister()
    }
  }, 300_000)

  it('finalizes a recovered PASS instead of persisting an unsettled intermediate run', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await ownedWorkspace()
    const definition = completionDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const hostGen = delayedReviewHost(workspace, 'PASS')
    const hostRecover = delayedReviewHost(workspace, 'PASS')
    try {
      apply(hostGen.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const firstTask = taskIdOf('Task')
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      await hostGen.watches.wait(() => true)
      const tool = hostGen.toolDefinitions.find((entry) => entry.name === 'workflows') as
        | {
            execute: (
              args: Record<string, unknown>,
              context: { agent: unknown; signal?: AbortSignal },
            ) => Promise<{ text?: string }>
          }
        | undefined
      if (tool === undefined) throw new Error('the workflows tool was not registered')
      const started = await acceptMutation(
        hostGen,
        tool.execute(
          { action: 'start', definitionId: definition.id, change: 'auth', task: firstTask },
          { agent: hostGen.agent, signal: new AbortController().signal },
        ),
      )
      const runId = started.runId
      await hostGen.waitForActivation(1)
      hostGen.releases[0]?.()
      await hostGen.signals.waitForRun(
        (event) => event.run.id === runId && event.run.status === 'completed',
      )
      const generated = await readAuthenticatedRun(workspace, runId, auth)
      if (generated === undefined) throw new Error('the generation run is missing')
      const generatedReview = generated?.steps.find((step) => step.id === 'review')
      if (generatedReview?.evidence?.kind !== 'record') {
        throw new Error('the generation record is missing')
      }
      if (typeof generatedReview.evidence.path !== 'string') {
        throw new Error('the generation record path is missing')
      }
      const recordPath = join(workspace, generatedReview.evidence.path).replaceAll('\\', '/')
      // The record was published, but the crash left the signed run unsettled.
      const crashed = {
        ...generated,
        status: 'running' as const,
        steps: generated.steps.map((step) => {
          const {
            evidence: _evidence,
            settlement: _settlement,
            phases: _phases,
            failureClass: _failureClass,
            reason: _reason,
            ...rest
          } = step
          return { ...rest, state: 'open' as const }
        }),
        updatedAt: Date.now() + 5_000,
      } as WorkflowRun
      await writeRun(workspace, crashed, auth)
      let recordReadFailed = false
      const normalizedRecordPath = recordPath.replaceAll('\\', '/').toLowerCase()
      const recordSuffix = normalizedRecordPath.slice(normalizedRecordPath.indexOf('/.dsh/'))
      fsFaults.failReadFor = (path) => {
        if (!path.replaceAll('\\', '/').toLowerCase().endsWith(recordSuffix)) return false
        recordReadFailed = true
        return true
      }
      apply(hostRecover.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      expect(await waitUntilBounded(() => recordReadFailed, 30_000)).toBe(true)
      fsFaults.failReadFor = undefined
      const recoverTool = hostRecover.toolDefinitions.find((entry) => entry.name === 'workflows') as
        | {
            execute: (
              args: Record<string, unknown>,
              context: { agent: unknown; signal?: AbortSignal },
            ) => Promise<{ text?: string }>
          }
        | undefined
      if (recoverTool === undefined) throw new Error('the workflows tool was not registered')
      await acceptMutation(
        hostRecover,
        recoverTool.execute(
          { action: 'start', definitionId: definition.id, change: 'auth', task: firstTask },
          { agent: hostRecover.agent, signal: new AbortController().signal },
        ),
      )
      const settled = await readAuthenticatedRun(workspace, runId, auth)
      expect(settled?.status).toBe('completed')
      expect(settled?.steps.map((step) => step.state)).toEqual(['done', 'done'])
      expect(settled?.steps.find((step) => step.id === 'review')?.phases?.settledAt).toBeTypeOf(
        'number',
      )
      expect(hostRecover.digests).toEqual([])
      expect(hostRecover.releases).toHaveLength(0)
    } finally {
      fsFaults.failReadFor = undefined
      for (const release of hostGen.releases) release()
      for (const release of hostRecover.releases) release()
      unregister()
    }
  }, 300_000)
})

describe('review admission races and completion acceptance', { timeout: 300_000 }, () => {
  it('measures request-to-admission on equivalent small and large authenticated histories', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const measure = async (
      historySize: number,
    ): Promise<{ readonly records: number; readonly admissionMs: number }> => {
      const workspace = await ownedWorkspace()
      const raw = JSON.parse(JSON.stringify(reviewDefinition())) as {
        settings: Record<string, unknown>
      }
      raw.settings.risk = 'high'
      const definition = validateDefinition(raw)
      const unregister = registerTestDefinition({
        source: 'workflows-test',
        definitions: [definition],
      })
      const host = delayedReviewHost(workspace, 'PASS', [], { askDelayMs: 40 })
      let recorded = 0
      try {
        const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
        const fillerBase = createRun({
          definition: 'filler',
          trigger: 'turn.stopping',
          session: 'session-filler',
          workspace,
          context: {},
          steps: ['only'],
          now: 500,
        })
        for (let start = 0; start < historySize; start += 100) {
          const batch = Array.from({ length: Math.min(100, historySize - start) }, (_, offset) =>
            writeRun(
              workspace,
              {
                ...fillerBase,
                id: `filler-${String(start + offset)}`,
                status: 'completed',
                nextStep: 'end',
                updatedAt: 500,
              },
              auth,
            ),
          )
          await Promise.all(batch)
        }
        apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
        const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as {
          execute: (
            args: Record<string, unknown>,
            context: { agent: unknown; signal?: AbortSignal },
          ) => Promise<{ text?: string }>
        }
        const started = await acceptMutation(
          host,
          tool.execute(
            { action: 'start', definitionId: definition.id, change: 'auth' },
            { agent: host.agent, signal: new AbortController().signal },
          ),
        )
        const runId = started.runId
        const run = await readAuthenticatedRun(workspace, runId, auth)
        const phases = run?.steps.find((step) => step.id === 'review')?.phases
        expect(phases?.requestedAt).toBeTypeOf('number')
        expect(phases?.admittedAt).toBeTypeOf('number')
        recorded = historySize + 1
        return {
          records: recorded,
          admissionMs: (phases?.admittedAt ?? 0) - (phases?.requestedAt ?? 0),
        }
      } finally {
        for (const release of host.releases) release()
        unregister()
      }
    }
    const small = await measure(0)
    const large = await measure(1_553)
    expect(small.records).toBe(1)
    expect(large.records).toBe(1_554)
    expect(small.admissionMs).toBeGreaterThanOrEqual(40)
    expect(large.admissionMs).toBeGreaterThanOrEqual(40)
    console.info(`review-admission-measurement ${JSON.stringify({ small, large })}`)
  }, 300_000)

  it('admits one winner for two concurrent starts of the same unit', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await ownedWorkspace()
    const definition = reviewDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      await recordInvolvement(workspace, 'session-1', 'auth')
      const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as {
        execute: (
          args: Record<string, unknown>,
          context: { agent: unknown; signal?: AbortSignal },
        ) => Promise<{ text?: string }>
      }
      const context = { agent: host.agent, signal: new AbortController().signal }
      const [first, second] = await Promise.all([
        acceptMutation(
          host,
          tool.execute({ action: 'start', definitionId: definition.id, change: 'auth' }, context),
        ),
        acceptMutation(
          host,
          tool.execute({ action: 'start', definitionId: definition.id, change: 'auth' }, context),
        ),
      ])
      const firstId = first.runId
      const secondId = second.runId
      expect(first.requestId).not.toBe(second.requestId)
      expect(secondId).toBe(firstId)
      await host.waitForActivation(1)
      expect(host.digests).toHaveLength(1)
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const runs = await listAuthenticatedRuns(workspace, auth)
      expect(runs.filter((run) => run.definition.id === definition.id)).toHaveLength(1)
      host.releases[0]?.()
    } finally {
      for (const release of host.releases) release()
      unregister()
    }
  }, 300_000)

  it('commits no run when the user stops during pre-admission confirmation', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await ownedWorkspace()
    const raw = JSON.parse(JSON.stringify(reviewDefinition())) as {
      settings: Record<string, unknown>
    }
    raw.settings.risk = 'high'
    const definition = validateDefinition(raw)
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    let askStarted: (() => void) | undefined
    const asking = new Promise<void>((resolve) => {
      askStarted = resolve
    })
    const host = delayedReviewHost(workspace, 'PASS', [], {
      askDelayMs: 80,
      onAskStart: () => askStarted?.(),
    })
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as {
        execute: (
          args: Record<string, unknown>,
          context: { agent: unknown; signal?: AbortSignal },
        ) => Promise<{ text?: string }>
      }
      const controller = new AbortController()
      const call = tool.execute(
        { action: 'start', definitionId: definition.id, change: 'auth' },
        { agent: host.agent, signal: controller.signal },
      )
      const submitted = parseSubmittedReceipt(await call)
      await asking
      controller.abort()
      const receipt = await waitForSettledMutation(host, submitted.requestId)
      expect(receipt).toMatchObject({
        ok: false,
        status: 'failed',
        durable: false,
        phase: 'failed',
      })
      expect(receipt.reason ?? '').toMatch(/stopped/u)
      expect(await listAuthenticatedRuns(workspace, auth)).toEqual([])
      expect(host.digests).toEqual([])
    } finally {
      for (const release of host.releases) release()
      unregister()
    }
  }, 300_000)

  it('measures at least 20 durable completions from the final approval publication', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await ownedWorkspace()
    const taskA = taskIdOf('Task A')
    const taskB = taskIdOf('Task B')
    const changes = Array.from({ length: 20 }, (_, index) => `accept-${String(index)}`)
    for (const change of changes) {
      const dir = join(workspace, 'openspec', 'changes', change)
      await mkdir(join(dir, 'specs', 'auth'), { recursive: true })
      await mkdir(join(dir, 'reviews'), { recursive: true })
      await writeFile(join(dir, 'proposal.md'), '# Proposal\n', 'utf8')
      await writeFile(
        join(dir, 'tasks.md'),
        '# Tasks\n\n## 1. Engine\n\n- [x] 1.1 Task A\n- [x] 1.2 Task B\n',
        'utf8',
      )
      await writeFile(join(dir, 'specs', 'auth', 'spec.md'), '# Spec\n', 'utf8')
    }
    execFileSync('git', ['add', '-A'], { cwd: workspace, stdio: 'ignore' })
    execFileSync('git', ['commit', '-qm', 'acceptance changes'], {
      cwd: workspace,
      stdio: 'ignore',
    })
    const definition = completionDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      const expected = new Set<string>()
      const settledAtById = new Map<string, number>()
      const settledWaiters = new Map<string, (at: number) => void>()
      const observers = host.signals.observers
      apply(
        host.ctx as never,
        { reviewers: { codex: { provider: 'codex-subagent' } } },
        {
          ...observers,
          runPersisted: (target: string, run: WorkflowRun) => {
            observers.runPersisted?.(target, run)
            if (run.status === 'completed' && expected.has(run.id) && !settledAtById.has(run.id)) {
              const at = Date.now()
              settledAtById.set(run.id, at)
              settledWaiters.get(run.id)?.(at)
              settledWaiters.delete(run.id)
            }
          },
        },
      )
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as {
        execute: (
          args: Record<string, unknown>,
          context: { agent: unknown; signal?: AbortSignal },
        ) => Promise<{ text?: string }>
      }
      const started = await Promise.all(
        changes.map(async (change) => {
          const result = await acceptMutation(
            host,
            tool.execute(
              { action: 'start', definitionId: definition.id, change, task: taskA },
              { agent: host.agent, signal: new AbortController().signal },
            ),
          )
          return { change, runId: result.runId }
        }),
      )
      for (const { runId } of started) {
        expected.add(runId)
      }
      await host.waitForActivation(changes.length)
      const reviewSettled = host.signals.waitForRun(
        (event) =>
          expected.has(event.run.id) &&
          event.run.steps.find((step) => step.id === 'review')?.state === 'done' &&
          event.run.steps.find((step) => step.id === 'complete-review')?.state === 'open',
        expected.size,
      )
      for (const release of host.releases) release()
      await reviewSettled
      // Every run has a genuinely accepted reviewer PASS and awaits the final
      // approval supplied externally below.
      const approvalByChange = new Map<string, Record<string, unknown>>()
      expect(
        await waitUntilBounded(async () => {
          for (const { change } of started) {
            if (approvalByChange.has(change)) continue
            try {
              const raw = await readFile(
                join(workspace, 'openspec', 'changes', change, 'reviews', `${taskA}.json`),
                'utf8',
              )
              approvalByChange.set(change, JSON.parse(raw) as Record<string, unknown>)
            } catch {
              return false
            }
          }
          return true
        }),
      ).toBe(true)
      for (const approval of approvalByChange.values()) {
        expect(approval.verdict).toBe('PASS')
        expect(approval.taskId).toBe(taskA)
      }
      const samples: number[] = []
      for (const [index, { change, runId }] of started.entries()) {
        const template = approvalByChange.get(change)
        if (template === undefined) throw new Error(`the approval for ${change} is missing`)
        const finalApproval = {
          ...template,
          taskId: taskB,
          time: new Date(Date.UTC(2026, 11, 14, 12, 0, index)).toISOString(),
        }
        const finalPath = join(workspace, 'openspec', 'changes', change, 'reviews', `${taskB}.json`)
        const temporary = `${finalPath}.${String(index)}.tmp`
        await writeFile(temporary, `${JSON.stringify(finalApproval, null, 2)}\n`, 'utf8')
        await rename(temporary, finalPath)
        // The publication boundary is the atomic rename; a controlled delay
        // before verification must be included in the measured interval.
        const publishedAt = Date.now()
        const settled = new Promise<number>((resolve, reject) => {
          const timer = setTimeout(() => {
            settledWaiters.delete(runId)
            reject(new Error(`missing durable settlement for ${runId}`))
          }, 10_000)
          settledWaiters.set(runId, (at) => {
            clearTimeout(timer)
            resolve(at)
          })
        })
        await new Promise((resolve) => setTimeout(resolve, 20))
        for (const trigger of host.watchTriggers) trigger.changed()
        const settledAt = await settled
        samples.push(settledAt - publishedAt)
      }
      const modes: Record<string, number> = {}
      const fallbackCategories: Record<string, number> = {}
      for (const { change, runId } of started) {
        const run = await readAuthenticatedRun(workspace, runId, auth)
        expect(run?.status).toBe('completed')
        expect(run?.session).toBe('session-1')
        expect(run?.context.name).toBe(change)
        expect(run?.steps.find((step) => step.id === 'complete-review')?.state).toBe('done')
        const review = run?.steps.find((step) => step.id === 'review')
        const mode = review?.reviewMode ?? 'unknown'
        modes[mode] = (modes[mode] ?? 0) + 1
        if (review?.fallbackReason !== undefined) {
          fallbackCategories[review.fallbackReason] =
            (fallbackCategories[review.fallbackReason] ?? 0) + 1
        }
        expect(review?.phases?.coverageAt).toBeTypeOf('number')
        expect(review?.phases?.settledAt).toBeTypeOf('number')
        expect(review?.phases?.settledAt).toBeGreaterThanOrEqual(review?.phases?.coverageAt ?? 0)
      }
      expect(expected.size).toBeGreaterThanOrEqual(20)
      expect(samples).toHaveLength(expected.size)
      expect(samples.every((value) => value >= 0)).toBe(true)
      const ordered = [...samples].sort((left, right) => left - right)
      const p95 = ordered[Math.ceil(ordered.length * 0.95) - 1]!
      const median =
        ordered.length % 2 === 1
          ? ordered[Math.floor(ordered.length / 2)]!
          : Math.round((ordered[ordered.length / 2 - 1]! + ordered[ordered.length / 2]!) / 2)
      expect(ordered).toHaveLength(20)
      expect(p95).toBeLessThanOrEqual(5_000)
      console.info(
        `review-completion-acceptance ${JSON.stringify({
          count: ordered.length,
          median,
          p95,
          max: ordered.at(-1),
          missing: expected.size - ordered.length,
          modes,
          fallbackCategories,
        })}`,
      )
      expect(host.digests).toHaveLength(20)
    } finally {
      for (const release of host.releases) release()
      unregister()
    }
  }, 300_000)
})

describe('real review diagnostic paths and recovery completion', { timeout: 300_000 }, () => {
  it('records snapshot mode before verdict and rejects a tampered live feed and status', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await ownedWorkspace()
    const definition = reviewDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as {
        execute: (
          args: Record<string, unknown>,
          context: { agent: unknown; signal?: AbortSignal },
        ) => Promise<{ text?: string }>
      }
      const started = await acceptMutation(
        host,
        tool.execute(
          { action: 'start', definitionId: definition.id, change: 'auth' },
          { agent: host.agent, signal: new AbortController().signal },
        ),
      )
      const runId = started.runId
      await host.waitForActivation(1)
      const run = await readAuthenticatedRun(workspace, runId, auth)
      const step = run?.steps.find((candidate) => candidate.id === 'review')
      expect(step?.reviewMode).toBe('snapshot')
      expect(step?.fallbackReason).toBeUndefined()
      const route = host.routes.find((candidate) => candidate.path === LIVE_REVIEWS_ROUTE)
      if (route === undefined) throw new Error('the live review route is missing')
      const readFeed = async (): Promise<Record<string, unknown> | undefined> => {
        const response = await route.fetch(
          new Request(`http://localhost${LIVE_REVIEWS_ROUTE}?sessions=session-1`),
        )
        const body = (await response.json()) as {
          readonly live: ReadonlyArray<Record<string, unknown>>
        }
        return body.live.find((entry) => entry.runId === runId)
      }
      let liveEntry: Record<string, unknown> | undefined
      await waitUntilBounded(async () => {
        liveEntry = await readFeed()
        return liveEntry?.reviewMode === 'snapshot'
      }, 120_000)
      expect(liveEntry?.reviewMode).toBe('snapshot')
      expect(liveEntry?.durations).toBeTypeOf('object')
      const status = await tool.execute(
        { action: 'status', runId },
        { agent: host.agent, signal: new AbortController().signal },
      )
      expect(status.text).toContain('mode snapshot')
      expect(status.text).toContain(
        `admission=${String(
          (liveEntry?.durations as Record<string, number | string> | undefined)?.admission ??
            'missing',
        )}ms`,
      )
      const file = join(workspace, '.dsh', 'workflows', 'runs', `${runId}.json`)
      const raw = await readFile(file, 'utf8')
      const requestedAt = step?.phases?.requestedAt ?? 0
      await writeFile(
        file,
        raw.replace(
          `"requestedAt": ${String(requestedAt)}`,
          `"requestedAt": ${String(requestedAt + 1)}`,
        ),
        'utf8',
      )
      const tamperedEntry = await readFeed()
      expect(tamperedEntry).toBeDefined()
      expect(tamperedEntry).not.toHaveProperty('reviewMode')
      expect(tamperedEntry).not.toHaveProperty('durations')
      await expect(
        tool.execute(
          { action: 'status', runId },
          { agent: host.agent, signal: new AbortController().signal },
        ),
      ).rejects.toThrow(/not authenticated/u)
      host.releases[0]?.()
    } finally {
      for (const release of host.releases) release()
      unregister()
    }
  })

  it('records the forced live fallback category from a real start through settlement', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await ownedWorkspace()
    await writeFile(join(workspace, 'conflict.txt'), 'base\n', 'utf8')
    execFileSync('git', ['add', 'conflict.txt'], { cwd: workspace, stdio: 'ignore' })
    execFileSync('git', ['commit', '-qm', 'conflict base'], { cwd: workspace, stdio: 'ignore' })
    const baseBranch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: workspace,
      encoding: 'utf8',
    }).trim()
    execFileSync('git', ['checkout', '-qb', 'side'], { cwd: workspace, stdio: 'ignore' })
    await writeFile(join(workspace, 'conflict.txt'), 'side\n', 'utf8')
    execFileSync('git', ['commit', '-qam', 'side'], { cwd: workspace, stdio: 'ignore' })
    execFileSync('git', ['checkout', '-q', baseBranch], { cwd: workspace, stdio: 'ignore' })
    await writeFile(join(workspace, 'conflict.txt'), 'main\n', 'utf8')
    execFileSync('git', ['commit', '-qam', 'main'], { cwd: workspace, stdio: 'ignore' })
    try {
      execFileSync('git', ['merge', 'side'], { cwd: workspace, stdio: 'ignore' })
    } catch {
      // Expected: unresolved merge entries force guarded live mode.
    }
    const definition = reviewDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as {
        execute: (
          args: Record<string, unknown>,
          context: { agent: unknown; signal?: AbortSignal },
        ) => Promise<{ text?: string }>
      }
      const started = await acceptMutation(
        host,
        tool.execute(
          { action: 'start', definitionId: definition.id, change: 'auth' },
          { agent: host.agent, signal: new AbortController().signal },
        ),
      )
      const runId = started.runId
      await host.waitForActivation(1)
      const liveStep = (await readAuthenticatedRun(workspace, runId, auth))?.steps.find(
        (candidate) => candidate.id === 'review',
      )
      expect(liveStep?.reviewMode).toBe('live')
      expect(liveStep?.fallbackReason).toBe('unmerged-index')
      host.releases[0]?.()
      await host.signals.waitForRun(
        (event) =>
          event.run.id === runId &&
          event.run.steps.find((step) => step.id === 'review')?.state === 'done' &&
          event.run.steps.find((step) => step.id === 'review')?.phases?.settledAt !== undefined,
      )
      const settled = await readAuthenticatedRun(workspace, runId, auth)
      const settledStep = settled?.steps.find((candidate) => candidate.id === 'review')
      expect(settledStep?.reviewMode).toBe('live')
      expect(settledStep?.fallbackReason).toBe('unmerged-index')
      expect(settledStep?.phases?.settledAt).toBeTypeOf('number')
    } finally {
      for (const release of host.releases) release()
      unregister()
    }
  })

  it('settles recovered coverage when the final approval arrives without a turn close', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await ownedWorkspace()
    const taskA = taskIdOf('Task A')
    const taskB = taskIdOf('Task B')
    await writeFile(
      join(workspace, 'openspec', 'changes', 'auth', 'tasks.md'),
      '# Tasks\n\n## 1. Engine\n\n- [x] 1.1 Task A\n- [x] 1.2 Task B\n',
      'utf8',
    )
    const definition = completionDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    await mkdir(join(workspace, 'openspec', 'changes', 'auth', 'reviews'), { recursive: true })
    await writeFile(
      join(workspace, 'openspec', 'changes', 'auth', 'reviews', `${taskA}.json`),
      `${JSON.stringify(
        {
          rule: 'task-review',
          change: 'auth',
          scope: 'task',
          taskId: taskA,
          digest: 'a'.repeat(64),
          verdict: 'PASS',
          findings: [],
          target: { provider: 'codex-subagent' },
          time: '2026-12-14T10:00:00.000Z',
        },
        null,
        2,
      )}\n`,
      'utf8',
    )
    const base = createRun({
      definition: definition.id,
      trigger: 'turn.stopping',
      session: 'session-crashed',
      workspace,
      context: { name: 'auth', section: '1', sectionTitle: '1. Engine', taskIds: [taskA, taskB] },
      steps: ['review', 'complete-review'],
      now: 1_000,
    })
    const crashed = settleStep(base, 'review', 'done', { at: 1_100 })
    await writeRun(workspace, crashed, auth)
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      await waitForFileContent(
        join(workspace, '.dsh', 'workflows', 'runs', `${crashed.id}.json`),
        (text) => text !== undefined && (JSON.parse(text) as WorkflowRun).status === 'interrupted',
      )
      await writeFile(
        join(workspace, 'openspec', 'changes', 'auth', 'reviews', `${taskB}.json`),
        `${JSON.stringify(
          {
            rule: 'task-review',
            change: 'auth',
            scope: 'task',
            taskId: taskB,
            digest: 'a'.repeat(64),
            verdict: 'PASS',
            findings: [],
            target: { provider: 'codex-subagent' },
            time: '2026-12-14T10:00:01.000Z',
          },
          null,
          2,
        )}\n`,
        'utf8',
      )
      for (const trigger of host.watchTriggers) trigger.changed()
      await host.signals.waitForRun(
        (event) => event.run.id === crashed.id && event.run.status === 'completed',
      )
      const settled = await readAuthenticatedRun(workspace, crashed.id, auth)
      expect(settled?.status).toBe('completed')
      expect(settled?.session).toBe('session-crashed')
      expect(host.digests).toEqual([])
      expect(settled?.steps.find((step) => step.id === 'complete-review')?.state).toBe('done')
      const review = settled?.steps.find((step) => step.id === 'review')
      expect(review?.phases?.coverageAt).toBeTypeOf('number')
      expect(review?.phases?.settledAt).toBeTypeOf('number')
    } finally {
      for (const release of host.releases) release()
      unregister()
    }
  })
})

async function twoTaskWorkspace(): Promise<{ workspace: string; secondText: string }> {
  const workspace = await ownedWorkspace()
  const secondText = 'Second task'
  await writeFile(
    join(workspace, 'openspec/changes/auth/tasks.md'),
    `# Tasks\n\n## 1. Engine (lane 1, owns \`src/**\`)\n\n- [x] 1.1 Task\n- [x] 1.2 ${secondText}\n`,
    'utf8',
  )
  execFileSync('git', ['add', '-A'], { cwd: workspace, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'second task'], { cwd: workspace, stdio: 'ignore' })
  return { workspace, secondText }
}

describe('review completion lifecycle faults', { timeout: 300_000 }, () => {
  it('waits for a paused publication to fail and roll back before completing coverage', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const { workspace, secondText } = await twoTaskWorkspace()
    const definition = completionDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    let releasePublication: () => void = () => undefined
    const releaseClose: () => void = () => undefined
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const firstTask = taskIdOf('Task')
      const secondTask = taskIdOf(secondText)
      await host.watches.wait(() => true)
      const waiting = await seedWaitingCompletion(workspace, definition)
      const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as
        | {
            execute: (
              args: Record<string, unknown>,
              context: { agent: unknown; signal?: AbortSignal },
            ) => Promise<{ text?: string }>
          }
        | undefined
      if (tool === undefined) throw new Error('the workflows tool was not registered')
      const started = await acceptMutation(
        host,
        tool.execute(
          { action: 'start', definitionId: definition.id, change: 'auth', task: secondTask },
          { agent: host.agent, signal: new AbortController().signal },
        ),
      )
      expect(started.runId).toEqual(expect.any(String))
      await host.waitForActivation(1)
      await writeTaskApproval(workspace, firstTask, '01')
      const publicationGate = new Promise<void>((resolve) => {
        releasePublication = resolve
      })
      let publicationPaused = false
      let recordWrites = 0
      fsFaults.pauseWrite = publicationGate
      fsFaults.pauseWriteFor = (path) => {
        if (!path.includes('/workflows/records/') || !path.endsWith('.tmp')) return false
        recordWrites += 1
        return recordWrites === 1
      }
      fsFaults.onWritePaused = () => {
        publicationPaused = true
      }
      host.releases[0]?.()
      expect(await waitUntilBounded(() => publicationPaused, 10_000)).toBe(true)
      // The portable PASS exists while writeLocal is paused; ordinary
      // advancement must wait for the publication outcome, not trust it.
      let closingSettled = false
      const closing = host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 }).then(() => {
        closingSettled = true
      })
      await new Promise((resolve) => setTimeout(resolve, 400))
      expect(closingSettled).toBe(false)
      expect(
        (await readAuthenticatedRun(workspace, waiting.id, auth))?.steps.find(
          (step) => step.id === 'complete-review',
        )?.state,
      ).toBe('open')
      expect((await readAuthenticatedRun(workspace, waiting.id, auth))?.status).not.toBe(
        'completed',
      )
      fsFaults.failWriteFor = (path) =>
        path.includes('/workflows/records/') && path.endsWith('.tmp')
      releasePublication()
      await closing
      expect((await readAuthenticatedRun(workspace, waiting.id, auth))?.status).not.toBe(
        'completed',
      )
      const approvalPath = join(
        workspace,
        'openspec',
        'changes',
        'auth',
        'reviews',
        `${secondTask}.json`,
      )
      await expect(readFile(approvalPath, 'utf8')).rejects.toThrow()
    } finally {
      fsFaults.pauseWrite = undefined
      fsFaults.pauseWriteFor = undefined
      fsFaults.onWritePaused = undefined
      fsFaults.failWriteFor = undefined
      releasePublication()
      releaseClose()
      for (const release of host.releases) release()
      unregister()
    }
  }, 300_000)

  it('stops a reclaim when the run owner turns stopped during the final write', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const { workspace, secondText } = await twoTaskWorkspace()
    const definition = completionDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    let releaseFinal: () => void = () => undefined
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const firstTask = taskIdOf('Task')
      const secondTask = taskIdOf(secondText)
      await host.watches.wait(() => true)
      const seeded = await seedWaitingCompletion(workspace, definition, 'session-1')
      await writeRun(workspace, setRunStatus(seeded, 'interrupted', Date.now()), auth)
      await writeTaskApproval(workspace, firstTask, '01')
      const ownerStop = new AbortController()
      await host.emit('agent/turn-stopping', {
        agent: host.agent,
        turn: 1,
        signal: ownerStop.signal,
      })
      const finalGate = new Promise<void>((resolve) => {
        releaseFinal = resolve
      })
      let writes = 0
      let finalPaused = false
      fsFaults.pauseWrite = finalGate
      fsFaults.pauseWriteFor = (path) => {
        if (!path.includes(seeded.id) || !path.endsWith('.tmp')) return false
        writes += 1
        if (writes === 2) finalPaused = true
        return writes === 2
      }
      await writeTaskApproval(workspace, secondTask, '02')
      const closingAgent = {
        ...host.agent,
        id: 'session-2',
        session: { id: 'session-2', header: { origin: 'root' } },
      }
      const closing = host.emit('agent/turn-stopping', { agent: closingAgent, turn: 1 })
      expect(await waitUntilBounded(() => finalPaused, 10_000)).toBe(true)
      ownerStop.abort()
      releaseFinal()
      await closing
      const stored = await readAuthenticatedRun(workspace, seeded.id, auth)
      expect(stored?.status).toBe('running')
      const review = stored?.steps.find((step) => step.id === 'review')
      expect(review?.phases?.coverageAt).toBeTypeOf('number')
      expect(review?.phases?.settledAt).toBeUndefined()
      expect(stored?.steps.find((step) => step.id === 'complete-review')?.state).toBe('done')
    } finally {
      fsFaults.pauseWrite = undefined
      fsFaults.pauseWriteFor = undefined
      releaseFinal()
      for (const release of host.releases) release()
      unregister()
    }
  }, 300_000)

  it('does not finalize completion after the change is archived during the final write', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const { workspace, secondText } = await twoTaskWorkspace()
    const definition = completionDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    let releaseFinal: () => void = () => undefined
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const firstTask = taskIdOf('Task')
      const secondTask = taskIdOf(secondText)
      await host.watches.wait(() => true)
      const waiting = await seedWaitingCompletion(workspace, definition, 'session-1')
      const finalGate = new Promise<void>((resolve) => {
        releaseFinal = resolve
      })
      let writes = 0
      let finalPaused = false
      fsFaults.pauseWrite = finalGate
      fsFaults.pauseWriteFor = (path) => {
        if (!path.includes(waiting.id) || !path.endsWith('.tmp')) return false
        writes += 1
        if (writes === 2) finalPaused = true
        return writes === 2
      }
      await writeTaskApproval(workspace, firstTask, '01')
      await writeTaskApproval(workspace, secondTask, '02')
      for (const trigger of host.watchTriggers) trigger.changed()
      expect(await waitUntilBounded(() => finalPaused, 10_000)).toBe(true)
      const archive = join(workspace, 'openspec', 'changes', 'archive')
      await mkdir(archive, { recursive: true })
      await rename(join(workspace, 'openspec', 'changes', 'auth'), join(archive, 'auth'))
      releaseFinal()
      expect(
        await waitUntilBounded(async () => {
          const stored = await readAuthenticatedRun(workspace, waiting.id, auth)
          return stored?.status === 'completed'
        }, 500),
      ).toBe(false)
      const stored = await readAuthenticatedRun(workspace, waiting.id, auth)
      expect(stored?.status).not.toBe('completed')
      expect(stored?.steps.find((step) => step.id === 'review')?.phases?.settledAt).toBeUndefined()
    } finally {
      fsFaults.pauseWrite = undefined
      fsFaults.pauseWriteFor = undefined
      releaseFinal()
      for (const release of host.releases) release()
      unregister()
    }
  }, 300_000)

  it('does not republish a completed run after a losing ordinary advance resumes', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const { workspace, secondText } = await twoTaskWorkspace()
    const definition = completionDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    let releaseRead: () => void = () => undefined
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const firstTask = taskIdOf('Task')
      const secondTask = taskIdOf(secondText)
      await host.watches.wait(() => true)
      const waiting = await seedWaitingCompletion(workspace, definition, 'session-1')
      const readGate = new Promise<void>((resolve) => {
        releaseRead = resolve
      })
      let readPaused = false
      fsFaults.pauseRead = readGate
      fsFaults.pauseReadFor = (path) =>
        path.includes('/openspec/changes/auth/reviews/') && path.endsWith('.json')
      fsFaults.onReadPaused = () => {
        readPaused = true
      }
      await writeTaskApproval(workspace, firstTask, '01')
      await writeTaskApproval(workspace, secondTask, '02')
      const closing = host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      expect(await waitUntilBounded(() => readPaused, 10_000)).toBe(true)
      // The background completion wins while the ordinary advance is paused.
      const winnerAt = Date.now() + 1_000
      let winner = settleStep(waiting, 'complete-review', 'done', { at: winnerAt })
      winner = stampReviewPhase(winner, 'review', {
        coverageAt: winnerAt - 10,
        settledAt: winnerAt,
      })
      winner = setRunStatus(winner, 'completed', winnerAt)
      await writeRun(workspace, winner, auth)
      const completedBefore = host.signals.runs
        .values()
        .filter((event) => event.run.id === waiting.id && event.run.status === 'completed').length
      releaseRead()
      await closing
      const completedAfter = host.signals.runs
        .values()
        .filter((event) => event.run.id === waiting.id && event.run.status === 'completed').length
      expect(completedAfter).toBe(completedBefore)
      const stored = await readAuthenticatedRun(workspace, waiting.id, auth)
      expect(stored?.status).toBe('completed')
      expect(stored?.updatedAt).toBe(winner.updatedAt)
      expect(host.digests).toEqual([])
    } finally {
      fsFaults.pauseRead = undefined
      fsFaults.pauseReadFor = undefined
      fsFaults.onReadPaused = undefined
      releaseRead()
      for (const release of host.releases) release()
      unregister()
    }
  }, 300_000)

  it('does not reclaim after the closing turn stops while waiting for the run lock', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const { workspace, secondText } = await twoTaskWorkspace()
    const definition = completionDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    let releaseFileLock: (() => Promise<void>) | undefined
    try {
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const firstTask = taskIdOf('Task')
      const secondTask = taskIdOf(secondText)
      await writeTaskApproval(workspace, firstTask, '01')
      await writeTaskApproval(workspace, secondTask, '02')
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      await host.watches.wait(() => true)
      await host.signals.recoveries.wait((event) => event.workspace === workspace)
      const seeded = await seedWaitingCompletion(workspace, definition, 'session-1')
      await writeRun(workspace, setRunStatus(seeded, 'interrupted', Date.now()), auth)
      releaseFileLock = await acquireFileLock(workspace, `run-${seeded.id}`)
      const closingStop = new AbortController()
      const closingAgent = {
        ...host.agent,
        id: 'session-2',
        session: { id: 'session-2', header: { origin: 'root' } },
      }
      const closing = host.emit('agent/turn-stopping', {
        agent: closingAgent,
        turn: 1,
        signal: closingStop.signal,
      })
      await new Promise((resolve) => setTimeout(resolve, 300))
      closingStop.abort()
      await releaseFileLock()
      releaseFileLock = undefined
      await closing
      let stored = await readAuthenticatedRun(workspace, seeded.id, auth)
      await waitUntilBounded(async () => {
        stored = await readAuthenticatedRun(workspace, seeded.id, auth)
        return stored?.status === 'interrupted'
      }, 15_000)
      expect(stored?.status).toBe('interrupted')
      expect(stored?.steps.find((step) => step.id === 'review')?.phases?.coverageAt).toBeUndefined()
      expect(host.digests).toEqual([])
    } finally {
      await releaseFileLock?.().catch(() => undefined)
      for (const release of host.releases) release()
      unregister()
    }
  }, 300_000)
})

describe('review history route diagnostic identity', { timeout: 300_000 }, () => {
  const historyRecord = (overrides: Record<string, unknown>): Record<string, unknown> => ({
    rule: 'spec-review',
    change: 'auth',
    phase: 'spec',
    scope: 'whole',
    verdict: 'PASS',
    findings: [],
    digest: 'a'.repeat(64),
    reviewer: 'codex',
    target: { provider: 'codex-subagent' },
    time: '2026-11-18T20:55:00.000Z',
    ...overrides,
  })
  const writeHistory = async (
    workspace: string,
    path: string,
    value: Record<string, unknown>,
  ): Promise<void> => {
    await mkdir(join(workspace, path, '..'), { recursive: true })
    await writeFile(join(workspace, path), `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  }
  const fetchSettled = async (
    host: DelayedReviewHost,
    runId: string,
  ): Promise<Record<string, unknown> | undefined> => {
    const route = host.routes.find((entry) => entry.path === LIVE_REVIEWS_ROUTE)
    if (route === undefined) throw new Error('the live review route is missing')
    const response = await route.fetch(
      new Request(`http://localhost${LIVE_REVIEWS_ROUTE}?sessions=session-1`),
    )
    const body = (await response.json()) as {
      settled: ReadonlyArray<Record<string, unknown>>
    }
    return body.settled.find((entry) => entry.runId === runId)
  }

  it('keeps shared spec-review diagnostics but withholds them from another definition store on cold and warm reads', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await ownedWorkspace()
    const definition = validateDefinition({
      v: 1,
      id: 'another-spec',
      name: 'Another spec',
      version: 1,
      trigger: { kind: 'turn.stopping', match: {}, mode: 'shadow', dedupe: 'turn' },
      settings: {
        allowModelStart: true,
        risk: 'low',
        gateOwnership: 'own',
        allowIntent: false,
        gate: 'review',
        gateIdentity: 'another-spec',
      },
      steps: [
        {
          id: 'review',
          title: 'Review the whole spec',
          executor: 'review',
          review: { target: 'codex', instruction: 'review-spec', scope: 'whole', phase: 'spec' },
          evidence: {
            kind: 'record',
            rule: 'another-spec',
            change: '{name}',
            phase: 'spec',
            scope: 'whole',
            digest: 'current',
            verdicts: ['PASS', 'ERROR'],
            path: '.dsh/workflows/records/another-spec/{name}/spec.json',
          },
          next: 'end',
          blockTurnClose: true,
        },
      ],
    })
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      await host.watches.wait(() => true)
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const run = createRun({
        definition: { id: 'spec-review', name: 'Whole-spec review', version: 1 },
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace,
        context: { name: 'auth' },
        steps: ['review'],
        now: 1_000,
      })
      const signed: WorkflowRun = {
        ...run,
        steps: run.steps.map((step) => ({
          ...step,
          state: 'done' as const,
          reviewMode: 'live' as const,
          fallbackReason: 'scratch-ignore' as const,
          phases: { requestedAt: 200, admittedAt: 260 },
        })),
      }
      await writeRun(workspace, signed, auth)
      await writeHistory(
        workspace,
        '.dsh/workflows/records/another-spec/auth/spec.json',
        historyRecord({
          definition: 'another-spec',
          rule: 'another-spec',
          session: 'session-1',
          runId: signed.id,
        }),
      )
      for (let read = 0; read < 2; read += 1) {
        const entry = await fetchSettled(host, signed.id)
        expect(entry?.verdict).toBe('PASS')
        expect(entry?.store).toBe('another-spec')
        expect(entry).not.toHaveProperty('reviewMode')
        expect(entry).not.toHaveProperty('fallbackReason')
        expect(entry).not.toHaveProperty('durations')
      }
    } finally {
      for (const release of host.releases) release()
      unregister()
    }
  }, 300_000)

  it('retains the signed shared spec-review diagnostics on cold and warm reads', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await ownedWorkspace()
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      await host.watches.wait(() => true)
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const run = createRun({
        definition: { id: 'spec-review', name: 'Whole-spec review', version: 1 },
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace,
        context: { name: 'auth' },
        steps: ['review'],
        now: 1_000,
      })
      const signed: WorkflowRun = {
        ...run,
        steps: run.steps.map((step) => ({
          ...step,
          state: 'done' as const,
          reviewMode: 'live' as const,
          fallbackReason: 'scratch-ignore' as const,
          phases: { requestedAt: 200, admittedAt: 260 },
        })),
      }
      await writeRun(workspace, signed, auth)
      await writeHistory(
        workspace,
        '.dsh/workflows/records/spec-review/auth/spec.json',
        historyRecord({
          definition: 'spec-review',
          rule: 'spec-review',
          session: 'session-1',
          runId: signed.id,
        }),
      )
      for (let read = 0; read < 2; read += 1) {
        const entry = await fetchSettled(host, signed.id)
        expect(entry?.verdict).toBe('PASS')
        expect(entry?.reviewMode).toBe('live')
        expect(entry?.fallbackReason).toBe('scratch-ignore')
        expect(entry?.durations).toMatchObject({ admission: 60 })
      }
    } finally {
      for (const release of host.releases) release()
    }
  }, 300_000)

  it('withholds task-review diagnostics from a mismatched section task set on cold and warm reads', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await ownedWorkspace()
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      await host.watches.wait(() => true)
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const taskA = taskIdOf('Task')
      const taskB = taskIdOf('Second task')
      const sectionId = sectionRecordId('1')
      const run = createRun({
        definition: { id: 'task-review', name: 'Task review', version: 1 },
        trigger: 'fs.change',
        session: 'session-1',
        workspace,
        context: {
          name: 'auth',
          section: '1',
          sectionTitle: '1. Engine',
          taskId: sectionId,
          taskIds: [taskA, taskB],
        },
        steps: ['review', 'complete-review'],
        now: 1_000,
      })
      const signed: WorkflowRun = {
        ...run,
        steps: run.steps.map((step) =>
          step.id === 'review'
            ? {
                ...step,
                state: 'done' as const,
                reviewMode: 'live' as const,
                fallbackReason: 'scratch-ignore' as const,
                phases: { requestedAt: 200, admittedAt: 260 },
              }
            : step,
        ),
      }
      await writeRun(workspace, signed, auth)
      await writeHistory(
        workspace,
        `.dsh/workflows/records/task-review/auth/tasks/${sectionId}.json`,
        historyRecord({
          definition: 'task-review',
          rule: 'task-review',
          phase: 'task',
          scope: 'task',
          taskId: sectionId,
          section: '1',
          sectionTitle: '1. Engine',
          taskIds: [],
          session: 'session-1',
          runId: signed.id,
        }),
      )
      for (let read = 0; read < 2; read += 1) {
        const entry = await fetchSettled(host, signed.id)
        expect(entry?.verdict).toBe('PASS')
        expect(entry).not.toHaveProperty('reviewMode')
        expect(entry).not.toHaveProperty('fallbackReason')
        expect(entry).not.toHaveProperty('durations')
      }
    } finally {
      for (const release of host.releases) release()
    }
  }, 300_000)
})

describe('policy refusal reviewed content identity', { timeout: 300_000 }, () => {
  it('keeps an unscoped live-fallback refusal across another task’s approval and admits a material change', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await tempWorkspace()
    const changeDir = join(workspace, 'openspec', 'changes', 'auth')
    await mkdir(join(workspace, 'src'), { recursive: true })
    await mkdir(changeDir, { recursive: true })
    await writeFile(join(workspace, '.gitignore'), '.dsh/\n', 'utf8')
    await writeFile(join(workspace, 'src', 'app.ts'), 'export const version = 1\n', 'utf8')
    await writeFile(join(changeDir, 'proposal.md'), '# Proposal\n', 'utf8')
    await writeFile(
      join(changeDir, 'tasks.md'),
      '# Tasks\n\n- [x] 1.1 Task A\n- [x] 1.2 Task B\n',
      'utf8',
    )
    const git = (...args: string[]): void => {
      execFileSync('git', args, { cwd: workspace, stdio: 'ignore' })
    }
    git('init')
    git('config', 'user.name', 'review-host')
    git('config', 'user.email', 'review-host@example.test')
    git('add', '-A')
    git('commit', '-m', 'init')
    // The negation keeps `.dsh` unignored: snapshot creation refuses and the
    // review uses the supported live fallback.
    await writeFile(join(workspace, '.gitignore'), '.dsh/\n!.dsh/\n', 'utf8')
    const definition = reviewDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const taskA = taskIdOf('Task A')
    const taskB = taskIdOf('Task B')
    const recordPath = join(
      workspace,
      '.dsh',
      'workflows',
      'records',
      definition.id,
      'auth',
      'tasks',
      `${taskA}.json`,
    )
    const approvalPath = join(changeDir, 'reviews', `${taskB}.json`)
    const approvalText = `${JSON.stringify(
      {
        rule: definition.id,
        change: 'auth',
        scope: 'task',
        taskId: taskB,
        digest: 'c'.repeat(64),
        verdict: 'PASS',
        findings: [],
        target: { provider: 'codex-subagent' },
        time: '2026-01-01T00:00:00.000Z',
      },
      null,
      2,
    )}\n`
    const host = delayedReviewHost(workspace, 'CYBER_POLICY')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      await recordInvolvement(workspace, 'session-1', 'auth')
      const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as {
        execute: (
          args: Record<string, unknown>,
          context: { agent: unknown; signal?: AbortSignal },
        ) => Promise<{ text?: string }>
      }
      const startA = (current: DelayedReviewHost) => {
        const currentTool = current.toolDefinitions.find((entry) => entry.name === 'workflows') as
          | typeof tool
          | undefined
        if (currentTool === undefined) throw new Error('the workflows tool is unavailable')
        return currentTool.execute(
          { action: 'start', definitionId: definition.id, change: 'auth', task: taskA },
          { agent: current.agent, signal: new AbortController().signal },
        )
      }
      const first = await acceptMutation(host, startA(host))
      await host.signals.waitForReview(
        (status) => status.workspace === workspace && status.run.id === first.runId,
      )
      const original = await readFile(recordPath, 'utf8')
      const recordA = JSON.parse(original) as {
        readonly verdict: string
        readonly failureClass: string
        readonly error: string
        readonly digest: string
        readonly refusalInputDigest?: string
      }
      expect(recordA.verdict).toBe('ERROR')
      expect(recordA.failureClass).toBe('permission')
      expect(recordA.error).toMatch(/^CYBER_POLICY: /u)
      expect(recordA.refusalInputDigest).toMatch(/^[a-f0-9]{64}$/u)
      expect(host.digests).toHaveLength(1)
      const beforeApproval = await worktreeDigest(workspace, defaultGit)
      expect(beforeApproval).toBeTypeOf('string')

      await mkdir(join(changeDir, 'reviews'), { recursive: true })
      await writeFile(approvalPath, approvalText, 'utf8')
      const afterApproval = await worktreeDigest(workspace, defaultGit)
      expect(afterApproval).toBeTypeOf('string')
      expect(afterApproval).not.toBe(beforeApproval)

      for (let attempt = 0; attempt < 2; attempt += 1) {
        const repeated = await settleMutation(host, startA(host))
        expect(repeated.status).toBe('failed')
        expect(repeated.reason).toContain('CYBER_POLICY')
        expect(repeated.reason).toContain('/workflows retry-policy')
      }
      expect(host.digests).toHaveLength(1)
      expect(await readFile(recordPath, 'utf8')).toBe(original)
      expect(await readFile(approvalPath, 'utf8')).toBe(approvalText)

      // Recovery in a fresh host lifetime preserves the same restriction.
      const recoveredHost = delayedReviewHost(workspace, 'CYBER_POLICY')
      apply(recoveredHost.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
      })
      const recoveredRefusal = await settleMutation(recoveredHost, startA(recoveredHost))
      expect(recoveredRefusal.status).toBe('failed')
      expect(recoveredRefusal.reason).toContain('/workflows retry-policy')
      expect(recoveredHost.digests).toHaveLength(0)
      expect(await readFile(recordPath, 'utf8')).toBe(original)
      expect(await readFile(approvalPath, 'utf8')).toBe(approvalText)

      // A material implementation change becomes an eligible fresh round.
      await writeFile(join(workspace, 'src', 'app.ts'), 'export const version = 2\n', 'utf8')
      git('add', 'src/app.ts')
      git('commit', '-m', 'change implementation')
      const revised = await acceptMutation(recoveredHost, startA(recoveredHost))
      expect(revised.runId).not.toBe(first.runId)
      await recoveredHost.signals.waitForReview(
        (status) => status.workspace === workspace && status.run.id === revised.runId,
      )
      expect(recoveredHost.digests).toHaveLength(1)
    } finally {
      unregister()
      delete process.env.DSH_WORKFLOWS_HOST_KEY
    }
  }, 300_000)
})

describe('host-level integration review acceptance', { timeout: 300_000 }, () => {
  it('runs two independent integration reviews concurrently and coalesces a repeated obligation', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const parent = await tempWorkspace()
    const repo = join(parent, 'repo')
    await mkdir(repo, { recursive: true })
    const git = (...args: string[]): string =>
      execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
    git('init', '-b', 'main')
    git('config', 'user.name', 'review-host')
    git('config', 'user.email', 'review-host@example.test')
    await writeFile(join(repo, '.gitignore'), '.dsh/\n', 'utf8')
    await writeFile(join(repo, 'README.md'), 'base\n', 'utf8')
    git('add', '-A')
    git('commit', '-m', 'base')
    const changes = ['alpha', 'beta'] as const
    const workspaces = [join(parent, 'wt-alpha'), join(parent, 'wt-beta')]
    for (const [index, change] of changes.entries()) {
      const workspace = workspaces[index] as string
      git('worktree', 'add', '-b', `change/${change}`, workspace, 'main')
      const changeDir = join(workspace, 'openspec', 'changes', change)
      await mkdir(join(changeDir, 'specs', change), { recursive: true })
      await mkdir(join(changeDir, 'reviews'), { recursive: true })
      await mkdir(join(workspace, 'src'), { recursive: true })
      await writeFile(join(changeDir, 'proposal.md'), '# Proposal\n', 'utf8')
      await writeFile(join(changeDir, 'design.md'), '# Design\n', 'utf8')
      await writeFile(
        join(changeDir, 'tasks.md'),
        `# Tasks\n\n## 1. Lane (lane 1, owns \`src/**\`)\n\n- [x] 1.1 Deliver ${change}\n`,
        'utf8',
      )
      await writeFile(join(changeDir, 'specs', change, 'spec.md'), '# Spec\n', 'utf8')
      await writeFile(
        join(workspace, 'src', `${change}.ts`),
        `export const name = '${change}'\n`,
        'utf8',
      )
      const taskText = `Deliver ${change}`
      const taskId = taskIdOf(taskText)
      await writeFile(
        join(changeDir, 'reviews', `${taskId}.json`),
        `${JSON.stringify({
          rule: 'task-review',
          change,
          scope: 'task',
          taskId,
          digest: 'a'.repeat(64),
          verdict: 'PASS',
          findings: [],
          target: { provider: 'codex-subagent' },
          time: '2026-01-01T00:00:00.000Z',
        })}\n`,
        'utf8',
      )
      execFileSync('git', ['add', '-A'], { cwd: workspace, stdio: 'ignore' })
      execFileSync('git', ['commit', '-m', `prepare ${change}`], {
        cwd: workspace,
        stdio: 'ignore',
      })
      const specDigest = await currentSpecDigest(workspace, change)
      if (specDigest === undefined) throw new Error('missing spec digest')
      const recordDir = join(workspace, '.dsh', 'workflows', 'records', 'spec-review', change)
      await mkdir(recordDir, { recursive: true })
      await writeFile(
        join(recordDir, 'spec.json'),
        `${JSON.stringify({
          rule: 'spec-review',
          change,
          phase: 'spec',
          scope: 'whole',
          digest: specDigest,
          verdict: 'PASS',
          findings: [],
          target: { provider: 'codex-subagent' },
          time: '2026-01-01T00:00:00.000Z',
        })}\n`,
        'utf8',
      )
    }
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const hosts = changes.map((_change, index) =>
      delayedReviewHost(workspaces[index] as string, 'PASS'),
    )
    try {
      for (const [index, change] of changes.entries()) {
        apply(hosts[index]!.ctx as never, {
          reviewers: { codex: { provider: 'codex-subagent' } },
        })
        await recordInvolvement(workspaces[index] as string, 'session-1', change)
      }
      const startFor = async (index: number, change: string): Promise<string> => {
        const tool = hosts[index]!.toolDefinitions.find((entry) => entry.name === 'workflows') as
          | {
              execute: (
                args: Record<string, unknown>,
                context: { agent: unknown; signal: AbortSignal },
              ) => Promise<{ text?: string }>
            }
          | undefined
        if (tool === undefined) throw new Error('the workflows tool was not registered')
        return (
          await acceptMutation(
            hosts[index]!,
            tool.execute(
              { action: 'start', definitionId: 'integration-review', change },
              { agent: hosts[index]!.agent, signal: new AbortController().signal },
            ),
          )
        ).runId
      }
      const started = await Promise.all(changes.map((change, index) => startFor(index, change)))
      await Promise.all(hosts.map((host) => host.waitForActivation(1)))
      // Both held reviewers are active at once, one per change worktree.
      expect(hosts.map((host) => host.digests)).toEqual([
        [expect.any(String)],
        [expect.any(String)],
      ])
      const runIds = started
      for (const [index, change] of changes.entries()) {
        const runs = (await listAuthenticatedRuns(workspaces[index] as string, auth)).filter(
          (run) => run.definition.id === 'integration-review',
        )
        expect(runs).toHaveLength(1)
        expect(runs[0]?.context.name).toBe(change)
        expect(runs[0]?.id).toBe(runIds[index])
      }
      expect(runIds[0]).not.toBe(runIds[1])
      // A repeated explicit request and another close for the same obligation
      // reuse the live run and never activate a third reviewer.
      const tool = hosts[0]!.toolDefinitions.find((entry) => entry.name === 'workflows') as
        | {
            execute: (
              args: Record<string, unknown>,
              context: { agent: unknown; signal: AbortSignal },
            ) => Promise<{ text?: string }>
          }
        | undefined
      if (tool === undefined) throw new Error('the workflows tool was not registered')
      const repeated = await acceptMutation(
        hosts[0]!,
        tool.execute(
          { action: 'start', definitionId: 'integration-review', change: 'alpha' },
          { agent: hosts[0]!.agent, signal: new AbortController().signal },
        ),
      )
      expect(repeated.runId).toBe(runIds[0])
      expect(await startFor(0, 'alpha')).toBe(runIds[0])
      expect(hosts[0]!.digests).toHaveLength(1)
      expect(hosts[1]!.digests).toHaveLength(1)
      // Release both: each publishes its own PASS in its own worktree.
      for (const host of hosts) for (const release of host.releases) release()
      for (const [index, change] of changes.entries()) {
        const workspace = workspaces[index] as string
        expect(
          await waitUntilBounded(async () => {
            const record = await readFile(
              join(
                workspace,
                '.dsh',
                'workflows',
                'records',
                'integration-review',
                change,
                'integration.json',
              ),
              'utf8',
            ).catch(() => undefined)
            return record !== undefined && JSON.parse(record).verdict === 'PASS'
          }, 60_000),
        ).toBe(true)
      }
      expect(hosts.reduce((total, host) => total + host.digests.length, 0)).toBe(2)
    } finally {
      for (const host of hosts) for (const release of host.releases) release()
    }
  }, 300_000)

  it('does not let an older in-flight round settle a later conflict resolution at the same digest', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const parent = await tempWorkspace()
    const workspace = join(parent, 'repo')
    const baseTree = join(parent, 'base')
    await mkdir(join(workspace, 'openspec', 'changes', 'auth', 'specs', 'auth'), {
      recursive: true,
    })
    await mkdir(join(workspace, 'src'), { recursive: true })
    await writeFile(join(workspace, '.gitignore'), '.dsh/\n', 'utf8')
    await writeFile(join(workspace, 'conflict.txt'), 'base\n', 'utf8')
    await writeFile(join(workspace, 'src', 'engine.ts'), 'export const engine = 1\n', 'utf8')
    await writeFile(
      join(workspace, 'openspec', 'changes', 'auth', 'proposal.md'),
      '# Proposal\n',
      'utf8',
    )
    await writeFile(
      join(workspace, 'openspec', 'changes', 'auth', 'design.md'),
      '# Design\n',
      'utf8',
    )
    await writeFile(
      join(workspace, 'openspec', 'changes', 'auth', 'tasks.md'),
      '# Tasks\n\n## 1. Engine (lane 1, owns `src/**`)\n\n- [x] 1.1 Task\n',
      'utf8',
    )
    await writeFile(
      join(workspace, 'openspec', 'changes', 'auth', 'specs', 'auth', 'spec.md'),
      '# Spec\n',
      'utf8',
    )
    await writeTaskApproval(workspace, TASK_ID)
    const gitIn = (cwd: string, ...args: string[]): string =>
      execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
    gitIn(workspace, 'init', '-b', 'main')
    gitIn(workspace, 'config', 'user.name', 'review-host')
    gitIn(workspace, 'config', 'user.email', 'review-host@example.test')
    gitIn(workspace, 'add', '-A')
    gitIn(workspace, 'commit', '-m', 'base')
    gitIn(workspace, 'checkout', '-b', 'work')
    await writeFile(join(workspace, 'conflict.txt'), 'branch\n', 'utf8')
    gitIn(workspace, 'add', 'conflict.txt')
    gitIn(workspace, 'commit', '-m', 'branch implementation')
    const branchHead = gitIn(workspace, 'rev-parse', 'HEAD')
    const specDigest = await currentSpecDigest(workspace, 'auth')
    if (specDigest === undefined) throw new Error('missing spec digest')
    await seedWholePass(workspace, 'spec-review', 'spec', specDigest)
    gitIn(workspace, 'worktree', 'add', baseTree, 'main')
    const advanceBase = async (content: string, message: string): Promise<string> => {
      await writeFile(join(baseTree, 'conflict.txt'), content, 'utf8')
      gitIn(baseTree, 'add', 'conflict.txt')
      gitIn(baseTree, 'commit', '-m', message)
      return gitIn(baseTree, 'rev-parse', 'HEAD')
    }
    const resolveToBranch = async (message: string): Promise<string> => {
      let conflicted = false
      try {
        gitIn(workspace, 'merge', '--no-ff', '--no-edit', 'main')
      } catch {
        conflicted = true
      }
      expect(conflicted).toBe(true)
      await writeFile(join(workspace, 'conflict.txt'), 'branch\n', 'utf8')
      gitIn(workspace, 'add', 'conflict.txt')
      gitIn(workspace, 'commit', '-m', message)
      return gitIn(workspace, 'rev-parse', 'HEAD')
    }
    const mainA = await advanceBase('main A\n', 'base conflict A')
    expect(
      await runManagedBaseUpdate({
        workspace,
        change: 'auth',
        branch: 'work',
        base: 'main',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: false, conflict: { baseHead: mainA, branchHead } })
    const resolvedA = await resolveToBranch('resolve conflict A')
    const treeA = gitIn(workspace, 'rev-parse', `${resolvedA}^{tree}`)
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      await recordInvolvement(workspace, 'session-1', 'auth')
      const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as
        | {
            execute: (
              args: Record<string, unknown>,
              context: { agent: unknown; signal: AbortSignal },
            ) => Promise<{ text?: string }>
          }
        | undefined
      if (tool === undefined) throw new Error('the workflows tool was not registered')
      const start = () =>
        acceptMutation(
          host,
          tool.execute(
            { action: 'start', definitionId: 'integration-review', change: 'auth' },
            { agent: host.agent, signal: new AbortController().signal },
          ),
        )
      const first = await start()
      await host.waitForActivation(1)
      // A later conflict arrives after round A captured its inputs.
      const mainB = await advanceBase('main B\n', 'base conflict B')
      expect(
        await runManagedBaseUpdate({
          workspace,
          change: 'auth',
          branch: 'work',
          base: 'main',
          runGit: defaultGit,
        }),
      ).toMatchObject({ ok: false, conflict: { baseHead: mainB, branchHead: resolvedA } })
      const resolvedB = await resolveToBranch('resolve conflict B')
      const treeB = gitIn(workspace, 'rev-parse', `${resolvedB}^{tree}`)
      expect(resolvedB).not.toBe(resolvedA)
      expect(treeB).toBe(treeA)
      const recordPath = join(
        workspace,
        '.dsh',
        'workflows',
        'records',
        'integration-review',
        'auth',
        'integration.json',
      )
      const readRecord = async (): Promise<Record<string, unknown> | undefined> => {
        const text = await readFile(recordPath, 'utf8').catch(() => undefined)
        return text === undefined ? undefined : (JSON.parse(text) as Record<string, unknown>)
      }
      host.releases[0]?.()
      expect(
        await waitUntilBounded(async () => {
          const record = await readRecord()
          const resolution = record?.resolutionRevision as
            | { readonly conflictAt?: { readonly baseHead?: string } }
            | undefined
          return record?.verdict === 'PASS' && resolution?.conflictAt?.baseHead === mainA
        }, 60_000),
      ).toBe(true)
      const firstRecord = await readRecord()
      // The old PASS cannot clear the later obligation even at the same digest.
      expect(await readMergeState(workspace, 'auth')).toMatchObject({
        ok: true,
        state: { state: 'review-required', conflictAt: { baseHead: mainB, branchHead: resolvedA } },
      })
      expect(
        await conflictObligationStatus({ workspace, change: 'auth', runGit: defaultGit }),
      ).toMatchObject({ conflict: true, covered: false })
      expect(
        await authorizeMerge({
          workspace,
          change: 'auth',
          branch: 'work',
          base: 'main',
          runGit: defaultGit,
        }),
      ).toMatchObject({ ok: false })
      // A fresh covering round is required and clears the obligation on PASS.
      const second = await start()
      expect(second.runId).not.toBe(first.runId)
      await host.waitForActivation(2)
      host.releases.at(-1)?.()
      expect(
        await waitUntilBounded(async () => {
          const record = await readRecord()
          const resolution = record?.resolutionRevision as
            | { readonly head?: string; readonly conflictAt?: { readonly baseHead?: string } }
            | undefined
          return (
            record?.verdict === 'PASS' &&
            resolution?.conflictAt?.baseHead === mainB &&
            resolution?.head === resolvedB
          )
        }, 60_000),
      ).toBe(true)
      const secondRecord = await readRecord()
      expect(secondRecord?.digest).toBe(firstRecord?.digest)
      expect(
        await authorizeMerge({
          workspace,
          change: 'auth',
          branch: 'work',
          base: 'main',
          runGit: defaultGit,
        }),
      ).toEqual({ ok: true })
      expect(await readMergeState(workspace, 'auth')).toMatchObject({
        ok: true,
        state: { state: 'ready' },
      })
    } finally {
      for (const release of host.releases) release()
    }
  }, 300_000)
})
