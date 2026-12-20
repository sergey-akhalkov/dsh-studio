import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/**
 * Reproduces the v7.8.1 handler baseline from the tagged built library instead
 * of approximating it with recorded sleeps. The extracted copy is isolated in
 * the OS temp directory and instrumented only with awaitable test gates at the
 * external operations the old handlers await (recovery, history listing, Git
 * digest/fingerprint, review snapshot, run publication, journal append).
 */

export const V781_TAG = 'v7.8.1'
export const V781_COMMIT = '3dea23940e3ec2d3f2d2a530c1f65bf83fdc3afe'
export const V781_GATE = '__workflowsBaselineV781Gate'
export const BASELINE_RESOURCES = [
  'recovery',
  'history',
  'git',
  'snapshot',
  'publication',
  'journal',
  'locks',
] as const
export type BaselineResource = (typeof BASELINE_RESOURCES)[number]

export interface OperationReport {
  readonly label: string
  readonly budgetMs: number
  readonly gateHit: boolean
  readonly blocked: boolean
  readonly pendingAtMs?: number
  readonly settledAfterRelease: boolean
}

export interface V781ScenarioReport {
  readonly resource: BaselineResource
  readonly tag: string
  readonly operations: readonly OperationReport[]
  readonly expectedBlocked: readonly string[]
  readonly violations: readonly OperationReport[]
}

interface GateHandle {
  readonly entered: Promise<void>
  readonly release: () => void
  readonly hit: () => boolean
}

interface V781Modules {
  readonly index: {
    apply(ctx: unknown, config?: Record<string, unknown>, observers?: Record<string, unknown>): void
  }
  readonly registry: {
    definitionsRegistry: { register(contribution: unknown): () => void }
  }
  readonly definitions: { validateDefinition(raw: unknown): unknown }
  readonly runs: {
    createRun(input: Record<string, unknown>): Record<string, unknown>
    setRunStatus(
      run: Record<string, unknown>,
      status: string,
      now: number,
      reason?: string,
    ): Record<string, unknown>
    writeRun(workspace: string, run: Record<string, unknown>, auth: unknown): Promise<boolean>
  }
  readonly hostAuth: { HostAuth: { fromKey(key: Buffer): unknown } }
  readonly admissionLock: {
    acquireFileLock(
      workspace: string,
      name: string,
      options?: { timeoutMs?: number; pollMs?: number },
    ): Promise<() => Promise<void>>
  }
}

export interface V781Fixture {
  readonly root: string
  readonly packageRoot: string
  readonly modules: V781Modules
  armGate(resource: BaselineResource): GateHandle
  releaseAllGates(): void
  cleanup(): Promise<void>
}

const GATE_NEEDLES: ReadonlyArray<{
  readonly file: string
  readonly needle: string
  readonly gate: BaselineResource
}> = [
  {
    file: 'resume.js',
    needle:
      'export async function recoverRuns(workspace, auth, now = Date.now(), reconcile, only) {',
    gate: 'recovery',
  },
  {
    file: 'runs.js',
    needle: 'export async function listAuthenticatedRunsReporting(workspace, auth, options = {}) {',
    gate: 'history',
  },
  {
    file: 'runs.js',
    needle: 'export async function writeRun(workspace, run, auth, options = {}) {',
    gate: 'publication',
  },
  {
    file: 'git.js',
    needle: 'export async function worktreeDigest(cwd, runGit, signal) {',
    gate: 'git',
  },
  {
    file: 'git.js',
    needle: 'export async function implementationFingerprint(cwd, runGit, signal) {',
    gate: 'git',
  },
  {
    file: 'review-snapshot.js',
    needle:
      'export async function createReviewSnapshot(cwd, change, key, runGit, signal, afterCopy, onUnavailable, owner) {',
    gate: 'snapshot',
  },
  {
    file: 'journal.js',
    needle: '    async append(workspace, record) {',
    gate: 'journal',
  },
]

function packageRootFromHere(): string {
  return fileURLToPath(new URL('../../', import.meta.url))
}

function repoRootFromHere(): string {
  return fileURLToPath(new URL('../../../../', import.meta.url))
}

async function extractV781(root: string): Promise<void> {
  const archive = join(root, 'v781.tar')
  execFileSync(
    'git',
    [
      'archive',
      '--format=tar',
      '--output',
      archive,
      V781_TAG,
      'packages/plugin-workflows/lib',
      'packages/plugin-workflows/assets',
    ],
    { cwd: repoRootFromHere(), stdio: ['ignore', 'ignore', 'pipe'] },
  )
  const extracted = spawnSync('tar', ['-xf', archive, '-C', root], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (extracted.status !== 0) {
    throw new Error(`could not extract ${V781_TAG} baseline: ${extracted.stderr}`)
  }
  await rm(archive, { force: true })
}

async function linkDependencies(packageRoot: string, sourcePackageRoot: string): Promise<void> {
  const modules = join(packageRoot, 'node_modules')
  await mkdir(join(modules, '@deepseek-ai'), { recursive: true })
  const links: ReadonlyArray<readonly [string, string]> = [
    ['@deepseek-ai/schemastery', join(modules, '@deepseek-ai', 'schemastery')],
    ['yaml', join(modules, 'yaml')],
  ]
  for (const [source, destination] of links) {
    const target = await realpath(join(sourcePackageRoot, 'node_modules', source))
    await symlink(target, destination, process.platform === 'win32' ? 'junction' : 'dir')
  }
}

async function instrument(root: string): Promise<void> {
  for (const injection of GATE_NEEDLES) {
    const path = join(root, 'packages', 'plugin-workflows', 'lib', injection.file)
    const source = await readFile(path, 'utf8')
    const occurrences = source.split(injection.needle).length - 1
    if (occurrences !== 1) {
      throw new Error(
        `expected one gate insertion point for ${injection.gate} in ${injection.file}, found ${String(occurrences)}`,
      )
    }
    const gated = `${injection.needle}\n    await globalThis.${V781_GATE}?.('${injection.gate}');`
    await writeFile(path, source.replace(injection.needle, gated), 'utf8')
  }
}

export async function createV781Fixture(): Promise<V781Fixture> {
  const root = await mkdtemp(join(tmpdir(), 'workflows-baseline-v781-'))
  await extractV781(root)
  const packageRoot = join(root, 'packages', 'plugin-workflows')
  await linkDependencies(packageRoot, packageRootFromHere())
  await instrument(root)
  const importLib = (relative: string): Promise<unknown> =>
    import(pathToFileURL(join(packageRoot, 'lib', relative)).href)
  const modules: V781Modules = {
    index: (await importLib('index.js')) as V781Modules['index'],
    registry: (await importLib('registry.js')) as V781Modules['registry'],
    definitions: (await importLib('definitions.js')) as V781Modules['definitions'],
    runs: (await importLib('runs.js')) as V781Modules['runs'],
    hostAuth: (await importLib('host-auth.js')) as V781Modules['hostAuth'],
    admissionLock: (await importLib('admission-lock.js')) as V781Modules['admissionLock'],
  }
  let gateSequence = 0
  const gates = new Map<
    string,
    {
      readonly token: string
      readonly hit: { value: boolean }
      resolveEntered: () => void
      readonly releasePromise: Promise<void>
      release: () => void
    }
  >()
  const globalStore = globalThis as Record<string, unknown>
  globalStore[V781_GATE] = async (name: string): Promise<void> => {
    const gate = gates.get(name)
    if (gate === undefined) return
    gate.hit.value = true
    gate.resolveEntered()
    await gate.releasePromise
  }
  return {
    root,
    packageRoot,
    modules,
    armGate(resource: BaselineResource): GateHandle {
      gateSequence += 1
      const token = `${resource}-${String(gateSequence)}`
      let enteredResolve: () => void = () => undefined
      const entered = new Promise<void>((resolve) => {
        enteredResolve = resolve
      })
      const hit = { value: false }
      let releaseResolve: () => void = () => undefined
      const releasePromise = new Promise<void>((resolve) => {
        releaseResolve = resolve
      })
      const record = {
        token,
        hit,
        resolveEntered: () => enteredResolve(),
        releasePromise,
        release: () => releaseResolve(),
      }
      gates.set(resource, record)
      return {
        entered,
        hit: () => hit.value,
        release: () => {
          if (gates.get(resource)?.token !== token) return
          gates.delete(resource)
          record.release()
        },
      }
    },
    releaseAllGates(): void {
      for (const gate of gates.values()) gate.release()
      gates.clear()
    },
    async cleanup(): Promise<void> {
      for (const gate of gates.values()) gate.release()
      gates.clear()
      delete globalStore[V781_GATE]
      await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }).catch(
        () => undefined,
      )
    },
  }
}

type Listener = (...args: unknown[]) => unknown

interface OldHost {
  readonly ctx: Record<string, unknown>
  readonly agent: Record<string, unknown>
  readonly tools: Map<
    string,
    { execute: (args: unknown, exec: unknown) => Promise<{ text: string }> }
  >
  readonly emit: (name: string, ...args: unknown[]) => Promise<unknown>
  readonly dispose: () => void
}

function oldFakeHost(workspace: string): OldHost {
  const listeners = new Map<string, Listener[]>()
  const disposers: Array<() => void> = []
  const tools = new Map<
    string,
    { execute: (args: unknown, exec: unknown) => Promise<{ text: string }> }
  >()
  const add = (name: string, listener: Listener): (() => void) => {
    const list = listeners.get(name) ?? []
    list.push(listener)
    listeners.set(name, list)
    return () => undefined
  }
  const agent: Record<string, unknown> = {
    id: 'baseline-session',
    status: 'idle',
    session: {
      id: 'baseline-session',
      header: { origin: 'root', cwd: workspace },
      snapshotEvents: () => [],
    },
    ctx: { on: (name: string, listener: Listener) => add(name, listener) },
    steer: () => undefined,
    inject: () => undefined,
    inbox: { remove: () => true },
  }
  const ctx: Record<string, unknown> = {
    get(name: string): unknown {
      if (name === 'agents') {
        return {
          get: (id: string) => (id === 'baseline-session' ? agent : undefined),
          list: () => [agent],
        }
      }
      if (name === 'workingDirectory') return { get: () => workspace }
      if (name === 'fs') {
        return {
          resolve: async (path: string) => ({ targetKey: path }),
          watch: async () => async () => undefined,
        }
      }
      if (name === 'connection') return { fetch: { register: () => () => undefined } }
      if (name === 'systemPrompt') return { context: () => () => undefined }
      if (name === 'subagents') {
        return {
          getProvider: (id: string) => ({ id, name: id, capabilities: {} }),
          listProviders: () => [],
          startActivation: async () => {
            throw new Error('baseline reviewer activation is disabled')
          },
          resolveName: async () => undefined,
        }
      }
      if (name === 'tools') {
        return {
          get: (toolName: string) => tools.get(toolName),
          register: (definition: {
            name: string
            execute: (args: unknown, exec: unknown) => Promise<{ text: string }>
          }) => {
            tools.set(definition.name, definition)
            return () => tools.delete(definition.name)
          },
        }
      }
      return undefined
    },
    provide: () => undefined,
    on: (name: string, listener: Listener) => add(name, listener),
    effect(callback: () => () => void): () => void {
      const cleanup = callback()
      if (typeof cleanup === 'function') disposers.push(cleanup)
      return () => undefined
    },
  }
  const emit = async (name: string, ...args: unknown[]): Promise<unknown> => {
    const registered = [...(listeners.get(name) ?? [])]
    if (name === 'tools/pre-execute' || name === 'tools/execute') {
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
  }
  return {
    ctx,
    agent,
    tools,
    emit,
    dispose: (): void => {
      for (const cleanup of disposers.splice(0).reverse()) {
        try {
          cleanup()
        } catch {
          // Baseline teardown is best-effort.
        }
      }
      listeners.clear()
    },
  }
}

function makeGitWorkspace(workspace: string): void {
  const git = (args: readonly string[]): void => {
    execFileSync(
      'git',
      ['-c', 'user.email=baseline@example.test', '-c', 'user.name=baseline', ...args],
      { cwd: workspace, stdio: ['ignore', 'ignore', 'pipe'] },
    )
  }
  git(['init', '-q'])
  git(['config', 'core.autocrlf', 'false'])
  git(['add', '-A'])
  git(['commit', '-qm', 'baseline'])
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

interface RaceResult {
  readonly kind: 'settled' | 'rejected' | 'pending'
  readonly error?: string
}

async function raceFor(promise: Promise<unknown>, ms: number): Promise<RaceResult> {
  const outcome = promise.then(
    () => ({ kind: 'settled' as const }),
    (error: unknown) => ({
      kind: 'rejected' as const,
      error: error instanceof Error ? error.message : String(error),
    }),
  )
  return Promise.race([outcome, sleep(ms).then(() => ({ kind: 'pending' as const }))])
}

async function raceEntry(
  promise: Promise<unknown>,
  entered: Promise<void>,
  ms: number,
): Promise<'settled' | 'rejected' | 'entered' | 'timeout'> {
  const outcome = promise.then(
    (value) => ({ kind: 'settled' as const, value }),
    (error: unknown) => ({
      kind: 'rejected' as const,
      error: error instanceof Error ? error.message : String(error),
    }),
  )
  const result = await Promise.race([
    outcome.then((entry) => ({ kind: entry.kind })),
    entered.then(() => ({ kind: 'entered' as const })),
    sleep(ms).then(() => ({ kind: 'timeout' as const })),
  ])
  return result.kind
}

export async function runV781Scenario(
  fixture: V781Fixture,
  resource: BaselineResource,
): Promise<V781ScenarioReport> {
  const key = Buffer.from(process.env.DSH_WORKFLOWS_HOST_KEY ?? 'a'.repeat(64), 'hex')
  const auth = fixture.modules.hostAuth.HostAuth.fromKey(key)
  const workspace = await mkdtemp(join(tmpdir(), `workflows-baseline-v781-${resource}-`))
  const reports: OperationReport[] = []
  let host: OldHost | undefined
  let unregister: (() => void) | undefined
  let admissionRelease: (() => Promise<void>) | undefined
  let resumeRelease: (() => Promise<void>) | undefined
  let cancelRelease: (() => Promise<void>) | undefined
  let recoveryGate: GateHandle | undefined
  const releases: Array<Promise<void>> = []
  try {
    await mkdir(join(workspace, 'openspec', 'changes', 'auth', 'specs', 'auth'), {
      recursive: true,
    })
    await writeFile(
      join(workspace, 'openspec', 'changes', 'auth', 'tasks.md'),
      '# Tasks\n\n## 1. Engine (owns `src/**`)\n\n- [x] 1.1 First task\n',
      'utf8',
    )
    await writeFile(join(workspace, 'tracked.txt'), 'base\n', 'utf8')
    await writeFile(join(workspace, '.gitignore'), '.dsh/\n', 'utf8')
    makeGitWorkspace(workspace)

    const resumeSeed = fixture.modules.runs.setRunStatus(
      fixture.modules.runs.createRun({
        id: 'seed-resume',
        definition: 'baseline-v781-start',
        trigger: 'turn.stopping',
        session: 'baseline-session',
        workspace,
        context: { name: 'resume' },
        steps: ['requirements'],
        now: 1_000,
      }),
      'failed',
      1_001,
      'baseline seed',
    )
    const cancelSeed = fixture.modules.runs.createRun({
      id: 'seed-cancel',
      definition: 'baseline-v781-start',
      trigger: 'turn.stopping',
      session: 'baseline-session',
      workspace,
      context: { name: 'cancel' },
      steps: ['requirements'],
      now: 1_002,
    })
    await fixture.modules.runs.writeRun(workspace, resumeSeed, auth)
    await fixture.modules.runs.writeRun(workspace, cancelSeed, auth)

    unregister = fixture.modules.registry.definitionsRegistry.register({
      source: 'baseline-v781-test',
      definitions: [
        fixture.modules.definitions.validateDefinition({
          v: 1,
          id: 'baseline-v781-watch',
          name: 'Baseline watch',
          version: 1,
          trigger: {
            kind: 'tool.pre-execute',
            match: { tool: 'read' },
            mode: 'active',
            dedupe: 'callId',
          },
          settings: {
            allowModelStart: false,
            risk: 'low',
            gateOwnership: 'own',
            maxBlocks: 3,
            allowIntent: false,
          },
          steps: [
            {
              id: 'observe',
              title: 'Observe',
              executor: 'main',
              prompt: 'Observe.',
              evidence: { kind: 'file', path: 'out.md' },
              next: 'end',
            },
          ],
        }),
        fixture.modules.definitions.validateDefinition({
          v: 1,
          id: 'baseline-v781-start',
          name: 'Baseline start',
          version: 1,
          trigger: { kind: 'turn.stopping', match: {}, mode: 'shadow', dedupe: 'turn' },
          settings: {
            allowModelStart: true,
            risk: 'low',
            gateOwnership: 'own',
            maxBlocks: 3,
            allowIntent: false,
          },
          steps: [
            {
              id: 'requirements',
              title: 'Requirements',
              executor: 'main',
              prompt: 'Requirements.',
              evidence: { kind: 'file', path: 'out.md' },
              next: 'end',
            },
          ],
        }),
      ],
    })
    host = oldFakeHost(workspace)
    if (resource === 'recovery') recoveryGate = fixture.armGate('recovery')
    fixture.modules.index.apply(
      host.ctx,
      { maxRuns: 100, reviewers: { codex: { provider: 'codex-cli' } } },
      {},
    )
    await sleep(20)
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const probe = await host.emit(
        'tools/pre-execute',
        { agent: host.agent, callId: 'baseline-warmup', name: 'glob', arguments: {} },
        async () => ({ kind: 'continue' }),
      )
      if ((probe as { kind?: string } | undefined)?.kind === 'continue') break
      await sleep(5)
    }

    const gates = resource === 'locks' ? undefined : fixture
    let activeGate: GateHandle | undefined
    const arm = (): GateHandle | undefined => {
      if (gates === undefined) return undefined
      activeGate = gates.armGate(resource)
      return activeGate
    }
    const release = (): void => {
      activeGate?.release()
      activeGate = undefined
    }
    const finishPending = (promise: Promise<unknown>): void => {
      void promise.catch(() => undefined)
    }
    const pending = (promise: Promise<unknown>): void => {
      releases.push(
        promise.then(
          () => undefined,
          () => undefined,
        ),
      )
    }
    const invoke = async (
      label: string,
      budgetMs: number,
      action: () => Promise<unknown>,
      options: { readonly expectBlocked?: boolean; readonly keepGate?: boolean } = {},
    ): Promise<{ promise: Promise<unknown>; report: OperationReport }> => {
      const gate = arm()
      const promise = Promise.resolve().then(action)
      finishPending(promise)
      if (options.expectBlocked === true && gate !== undefined) {
        await raceEntry(promise, gate.entered, 5_000)
      }
      const horizon = Math.max(80, budgetMs + 50)
      const after = await raceFor(promise, horizon)
      const blocked = after.kind === 'pending'
      const report: OperationReport = {
        label,
        budgetMs,
        gateHit: gate?.hit() ?? false,
        blocked,
        ...(blocked ? { pendingAtMs: horizon } : {}),
        settledAfterRelease: false,
      }
      reports.push(report)
      if (options.keepGate !== true) {
        release()
        const post = await raceFor(promise, 1_500)
        if (post.kind !== 'pending') {
          reports[reports.length - 1] = { ...report, settledAfterRelease: true }
        }
      }
      return { promise, report: reports[reports.length - 1] ?? report }
    }

    const signal = new AbortController().signal
    const created = (): Promise<unknown> =>
      host?.emit('agent/created', { agent: host.agent }) ?? Promise.resolve()
    const preStep = (step: number): Promise<unknown> =>
      host?.emit(
        'agent/pre-step',
        {
          agent: host?.agent,
          turn: 1,
          step,
          messages: [],
          signal,
          modelSelection: { provider: 'p', model: 'm' },
        },
        async () => ({ kind: 'continue' }),
      ) ?? Promise.resolve()
    const preExecute = (callId: string): Promise<unknown> =>
      host?.emit(
        'tools/pre-execute',
        { agent: host?.agent, callId, name: 'read', arguments: { path: 'tracked.txt' } },
        async () => ({ kind: 'continue' }),
      ) ?? Promise.resolve()
    const execute = (callId: string): Promise<unknown> =>
      host?.emit(
        'tools/execute',
        { agent: host?.agent, callId, name: 'read', arguments: { path: 'tracked.txt' } },
        async () => ({ kind: 'continue' }),
      ) ?? Promise.resolve()
    const result = (callId: string): Promise<unknown> =>
      host?.emit(
        'tools/result',
        { agent: host?.agent, callId, name: 'read', arguments: { path: 'tracked.txt' } },
        { isError: false, content: [{ type: 'text', text: 'ok' }] },
      ) ?? Promise.resolve()
    const turnStopping = (): Promise<unknown> =>
      host?.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal }) ?? Promise.resolve()
    const tool = host.tools.get('workflows')
    if (tool === undefined) throw new Error('v7.8.1 workflows tool is not registered')
    const toolExec = { agent: host.agent, signal: new AbortController().signal }
    const startArgs = (): Record<string, unknown> =>
      resource === 'publication' ||
      resource === 'git' ||
      resource === 'snapshot' ||
      resource === 'locks'
        ? { action: 'start', definitionId: 'task-review', change: 'auth', section: '1' }
        : { action: 'start', definitionId: 'baseline-v781-start' }
    const start = (): Promise<unknown> => tool.execute(startArgs(), toolExec)
    const resume = (): Promise<unknown> =>
      tool.execute({ action: 'resume', runId: 'seed-resume' }, toolExec)
    const cancel = (): Promise<unknown> =>
      tool.execute({ action: 'cancel', runId: 'seed-cancel' }, toolExec)

    if (resource === 'locks') {
      admissionRelease = await fixture.modules.admissionLock.acquireFileLock(
        workspace,
        'admission',
        {
          timeoutMs: 15_000,
          pollMs: 5,
        },
      )
      resumeRelease = await fixture.modules.admissionLock.acquireFileLock(
        workspace,
        'run-seed-resume',
        { timeoutMs: 15_000, pollMs: 5 },
      )
      cancelRelease = await fixture.modules.admissionLock.acquireFileLock(
        workspace,
        'run-seed-cancel',
        { timeoutMs: 15_000, pollMs: 5 },
      )
    }

    if (resource === 'recovery') {
      const gate = recoveryGate ?? arm()
      const horizon = 80
      const createdPromise = created()
      finishPending(createdPromise)
      const createdOutcome = await raceFor(createdPromise, horizon)
      reports.push({
        label: 'agent/created',
        budgetMs: 10,
        gateHit: gate?.hit() ?? false,
        blocked: createdOutcome.kind === 'pending',
        ...(createdOutcome.kind === 'pending' ? { pendingAtMs: horizon } : {}),
        settledAfterRelease: false,
      })
      const stepOnePromise = preStep(1)
      finishPending(stepOnePromise)
      const stepOneOutcome = await raceFor(stepOnePromise, horizon)
      reports.push({
        label: 'agent/pre-step:1',
        budgetMs: 10,
        gateHit: gate?.hit() ?? false,
        blocked: stepOneOutcome.kind === 'pending',
        ...(stepOneOutcome.kind === 'pending' ? { pendingAtMs: horizon } : {}),
        settledAfterRelease: false,
      })
      const first = preExecute('baseline-trigger')
      finishPending(first)
      if (gate !== undefined) await raceEntry(first, gate.entered, 5_000)
      const preOutcome = await raceFor(first, horizon)
      reports.push({
        label: 'tools/pre-execute',
        budgetMs: 10,
        gateHit: gate?.hit() ?? false,
        blocked: preOutcome.kind === 'pending',
        ...(preOutcome.kind === 'pending' ? { pendingAtMs: horizon } : {}),
        settledAfterRelease: false,
      })
      const mutations = [start(), resume(), cancel()]
      for (const mutation of mutations) finishPending(mutation)
      for (const [label, mutation, budgetMs] of [
        ['workflows.start', mutations[0], 20],
        ['workflows.resume', mutations[1], 20],
        ['workflows.cancel', mutations[2], 20],
      ] as const) {
        if (mutation === undefined) continue
        const outcome = await raceFor(mutation, horizon)
        reports.push({
          label,
          budgetMs,
          gateHit: gate?.hit() ?? false,
          blocked: outcome.kind === 'pending',
          ...(outcome.kind === 'pending' ? { pendingAtMs: horizon } : {}),
          settledAfterRelease: false,
        })
      }
      release()
      recoveryGate = undefined
      for (const promise of [first, ...mutations]) pending(promise)
      await invoke('tools/execute', 10, () => execute('baseline-trigger'))
      await invoke('tools/result', 10, () => result('baseline-trigger'))
      await invoke('agent/pre-step:2', 10, () => preStep(2))
      await invoke('agent/turn-stopping', 15, turnStopping)
    } else if (resource === 'history') {
      await invoke('agent/created', 10, created)
      await invoke('agent/pre-step:1', 10, () => preStep(1))
      await invoke('tools/pre-execute', 10, () => preExecute('baseline-trigger'), {
        expectBlocked: true,
      })
      await invoke('tools/execute', 10, () => execute('baseline-trigger'))
      await invoke('tools/result', 10, () => result('baseline-trigger'))
      await invoke('agent/pre-step:2', 10, () => preStep(2))
      await invoke('agent/turn-stopping', 15, turnStopping, { expectBlocked: true })
      await invoke('workflows.start', 20, start, { expectBlocked: true })
      await invoke('workflows.resume', 20, resume)
      await invoke('workflows.cancel', 20, cancel)
    } else if (resource === 'journal') {
      await invoke('agent/created', 10, created)
      await invoke('agent/pre-step:1', 10, () => preStep(1))
      await invoke('tools/pre-execute', 10, () => preExecute('baseline-trigger'), {
        expectBlocked: true,
      })
      await invoke('tools/execute', 10, () => execute('baseline-trigger'))
      const gate = arm()
      const resultPromise = result('baseline-trigger')
      finishPending(resultPromise)
      const resultOutcome = await raceFor(resultPromise, 300)
      reports.push({
        label: 'tools/result',
        budgetMs: 10,
        gateHit: gate?.hit() ?? false,
        blocked: resultOutcome.kind === 'pending',
        settledAfterRelease: resultOutcome.kind !== 'pending',
      })
      const preStepPromise = preStep(2)
      finishPending(preStepPromise)
      const preStepOutcome = await raceFor(preStepPromise, 300)
      reports.push({
        label: 'agent/pre-step:2',
        budgetMs: 10,
        gateHit: gate?.hit() ?? false,
        blocked: preStepOutcome.kind === 'pending',
        settledAfterRelease: preStepOutcome.kind !== 'pending',
      })
      const stopping = turnStopping()
      finishPending(stopping)
      const horizon = 80
      const stopOutcome = await raceFor(stopping, horizon)
      reports.push({
        label: 'agent/turn-stopping',
        budgetMs: 15,
        gateHit: gate?.hit() ?? false,
        blocked: stopOutcome.kind === 'pending',
        ...(stopOutcome.kind === 'pending' ? { pendingAtMs: horizon } : {}),
        settledAfterRelease: false,
      })
      release()
      pending(stopping)
      await invoke('workflows.start', 20, start)
      await invoke('workflows.resume', 20, resume)
      await invoke('workflows.cancel', 20, cancel)
    } else if (resource === 'publication') {
      await invoke('agent/created', 10, created)
      await invoke('agent/pre-step:1', 10, () => preStep(1))
      await invoke('tools/pre-execute', 10, () => preExecute('baseline-trigger'))
      await invoke('tools/execute', 10, () => execute('baseline-trigger'))
      await invoke('tools/result', 10, () => result('baseline-trigger'))
      await invoke('agent/pre-step:2', 10, () => preStep(2))
      await invoke('agent/turn-stopping', 15, turnStopping)
      await invoke('workflows.start', 20, start, { expectBlocked: true })
      await invoke('workflows.resume', 20, resume, { expectBlocked: true })
      await invoke('workflows.cancel', 20, cancel, { expectBlocked: true })
    } else if (resource === 'git' || resource === 'snapshot') {
      await invoke('agent/created', 10, created)
      await invoke('agent/pre-step:1', 10, () => preStep(1))
      await invoke('tools/pre-execute', 10, () => preExecute('baseline-trigger'))
      await invoke('tools/execute', 10, () => execute('baseline-trigger'))
      await invoke('tools/result', 10, () => result('baseline-trigger'))
      await invoke('agent/pre-step:2', 10, () => preStep(2))
      await invoke('agent/turn-stopping', 15, turnStopping)
      await invoke('workflows.start', 20, start, { expectBlocked: true })
      await invoke('workflows.resume', 20, resume)
      await invoke('workflows.cancel', 20, cancel)
    } else {
      await invoke('agent/created', 10, created)
      await invoke('agent/pre-step:1', 10, () => preStep(1))
      const prePromise = preExecute('baseline-trigger')
      finishPending(prePromise)
      const horizon = 200
      const preOutcome = await raceFor(prePromise, horizon)
      reports.push({
        label: 'tools/pre-execute',
        budgetMs: 10,
        gateHit: false,
        blocked: preOutcome.kind === 'pending',
        ...(preOutcome.kind === 'pending' ? { pendingAtMs: horizon } : {}),
        settledAfterRelease: false,
      })
      if (admissionRelease !== undefined) {
        await admissionRelease()
        admissionRelease = undefined
      }
      await raceFor(prePromise, 1_500)
      await invoke('tools/execute', 10, () => execute('baseline-trigger'))
      await invoke('tools/result', 10, () => result('baseline-trigger'))
      await invoke('agent/pre-step:2', 10, () => preStep(2))
      await invoke('agent/turn-stopping', 15, turnStopping)
      admissionRelease = await fixture.modules.admissionLock.acquireFileLock(
        workspace,
        'admission',
        {
          timeoutMs: 15_000,
          pollMs: 5,
        },
      )
      const mutations = [start(), resume(), cancel()]
      for (const mutation of mutations) finishPending(mutation)
      for (const [label, mutation, budgetMs] of [
        ['workflows.start', mutations[0], 20],
        ['workflows.resume', mutations[1], 20],
        ['workflows.cancel', mutations[2], 20],
      ] as const) {
        if (mutation === undefined) continue
        const outcome = await raceFor(mutation, horizon)
        reports.push({
          label,
          budgetMs,
          gateHit: false,
          blocked: outcome.kind === 'pending',
          ...(outcome.kind === 'pending' ? { pendingAtMs: horizon } : {}),
          settledAfterRelease: false,
        })
      }
      for (const promise of mutations) pending(promise)
    }

    const expectedBlocked: Readonly<Record<BaselineResource, readonly string[]>> = {
      recovery: ['tools/pre-execute', 'workflows.start', 'workflows.resume', 'workflows.cancel'],
      history: ['tools/pre-execute', 'agent/turn-stopping', 'workflows.start'],
      git: ['workflows.start'],
      snapshot: ['workflows.start'],
      publication: ['workflows.start', 'workflows.resume', 'workflows.cancel'],
      journal: ['tools/pre-execute'],
      locks: ['tools/pre-execute', 'workflows.start', 'workflows.resume', 'workflows.cancel'],
    }
    const violations = reports.filter((entry) => entry.blocked)
    return {
      resource,
      tag: V781_TAG,
      operations: reports,
      expectedBlocked: expectedBlocked[resource],
      violations,
    }
  } finally {
    fixture.releaseAllGates()
    if (admissionRelease !== undefined) await admissionRelease().catch(() => undefined)
    if (resumeRelease !== undefined) await resumeRelease().catch(() => undefined)
    if (cancelRelease !== undefined) await cancelRelease().catch(() => undefined)
    host?.dispose()
    unregister?.()
    await Promise.race([Promise.all(releases), sleep(1_500)])
    await rm(workspace, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }).catch(
      () => undefined,
    )
  }
}
