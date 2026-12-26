import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { acquireFileLock } from '../../src/host/admission-lock.ts'
import { HostAuth } from '../../src/host/host-auth.ts'
import { apply, type WorkflowsObservers } from '../../src/host/index.ts'
import { definitionsRegistry } from '../../src/host/registry.ts'
import {
  createRun,
  listAuthenticatedRuns,
  readAuthenticatedRun,
  setRunStatus,
  type WorkflowRun,
  writeRun,
} from '../../src/host/runs.ts'

type Listener = (...args: unknown[]) => unknown
type CloseState = 'started' | 'ready' | 'failed' | 'consumed' | 'superseded' | 'cancelled'

const KEY = 'a'.repeat(64)
const TIMEOUT_REASON = 'unfulfilled (close preparation timeout)'
const WATERFALL_EVENTS = new Set(['agent/pre-step', 'tools/pre-execute', 'tools/execute'])
const TEMP_DIRECTORIES: string[] = []
const DEFINITION_CLEANUPS: Array<() => void> = []
let now = 1_000

beforeEach(() => {
  now = 1_000
  process.env.DSH_WORKFLOWS_HOST_KEY = KEY
  vi.spyOn(performance, 'now').mockImplementation(() => now)
})

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  delete process.env.DSH_WORKFLOWS_HOST_KEY
  for (const cleanup of DEFINITION_CLEANUPS.splice(0)) cleanup()
  for (const directory of TEMP_DIRECTORIES.splice(0)) {
    await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }).catch(
      () => undefined,
    )
  }
})

async function tempWorkspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-turn-close-regressions-'))
  TEMP_DIRECTORIES.push(directory)
  return directory
}

function auth(): HostAuth {
  return HostAuth.fromKey(Buffer.from(KEY, 'hex'))
}

function fakeHost(workspace: string) {
  const listeners = new Map<string, Listener[]>()
  const disposers: Array<() => void> = []
  const steers: unknown[] = []
  const removedMessages: unknown[] = []
  const tools = new Map<string, unknown>()
  // The merged goal-controller change treats work_checkpoint as installed by default.
  tools.set('work_checkpoint', { name: 'work_checkpoint' })
  const add = (name: string, listener: Listener): (() => void) => {
    const list = listeners.get(name) ?? []
    list.push(listener)
    listeners.set(name, list)
    return () => {}
  }
  const agent = {
    id: 'session-1',
    status: 'idle',
    session: { id: 'session-1', header: { origin: 'root' as const, cwd: workspace } },
    ctx: { on: () => () => {} },
    steer: (message: unknown) => {
      steers.push(message)
    },
    inject: () => {},
    inbox: {
      remove: (id: unknown) => {
        removedMessages.push(id)
        return true
      },
    },
  }
  const ctx = {
    get(name: string): unknown {
      if (name === 'agents') {
        return { get: (id: string) => (id === agent.id ? agent : undefined), list: () => [agent] }
      }
      if (name === 'workingDirectory') return { get: () => workspace }
      if (name === 'fs') {
        return {
          resolve: async (path: string) => ({ targetKey: path }),
          watch: async () => async () => {},
        }
      }
      if (name === 'connection') return { fetch: { register: () => () => {} } }
      if (name === 'tools') {
        return {
          get: (toolName: string) => tools.get(toolName),
          register: (definition: { name: string }) => {
            tools.set(definition.name, definition)
            return () => tools.delete(definition.name)
          },
        }
      }
      return undefined
    },
    provide: () => {},
    on: add,
    effect(callback: () => () => void): () => void {
      const cleanup = callback()
      if (typeof cleanup === 'function') disposers.push(cleanup)
      return () => {}
    },
  }
  const emit = async (name: string, ...args: unknown[]): Promise<unknown> => {
    const registered = [...(listeners.get(name) ?? [])]
    if (WATERFALL_EVENTS.has(name)) {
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
    listeners,
    steers,
    removedMessages,
    emit,
    dispose(): void {
      for (const cleanup of disposers.splice(0).reverse()) cleanup()
      listeners.clear()
    },
  }
}

function steerTexts(steers: readonly unknown[]): string[] {
  return steers.map((message) =>
    ((message as { content?: Array<{ text?: string }> }).content ?? [])
      .map((block) => block.text ?? '')
      .join(''),
  )
}

async function waitUntil(
  predicate: () => boolean | Promise<boolean>,
  label: string,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (await predicate()) return
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

function closeObserver(): {
  readonly observers: WorkflowsObservers
  readonly count: (session: string, turn: number, state: CloseState) => number
} {
  const events: Array<{ session: string; turn: number; state: CloseState }> = []
  return {
    observers: {
      turnClosePrepared: (_workspace, session, turn, state) => {
        events.push({ session, turn, state: state as CloseState })
      },
    },
    count: (session, turn, state) =>
      events.filter(
        (event) => event.session === session && event.turn === turn && event.state === state,
      ).length,
  }
}

function pendingSteers(texts: readonly string[]): string[] {
  return texts.filter((text) => text.includes('workflows state is being prepared'))
}

function refusalSteers(texts: readonly string[]): string[] {
  return texts.filter((text) => text.startsWith('the close is refused:'))
}

function reviewRule(id: string, maxBlocks: number): Record<string, unknown> {
  return {
    v: 1,
    id,
    name: id,
    version: 1,
    trigger: { kind: 'turn.stopping', match: {}, mode: 'shadow', dedupe: 'turn' },
    settings: {
      allowModelStart: true,
      risk: 'low',
      gateOwnership: 'own',
      maxBlocks,
      allowIntent: false,
      gate: 'review',
      gateIdentity: id,
    },
    steps: [
      {
        id: 'review',
        title: 'Review the change',
        executor: 'review',
        review: {
          target: 'codex',
          instruction: 'review-spec',
          scope: 'whole',
          phase: 'spec',
        },
        evidence: {
          kind: 'record',
          rule: id,
          change: '{name}',
          phase: 'spec',
          scope: 'whole',
          verdicts: ['PASS', 'ERROR'],
          digest: 'current',
          path: `.dsh/workflows/records/${id}/{name}/spec.json`,
        },
        next: 'end',
        blockTurnClose: true,
      },
    ],
  }
}

function reviewRunFor(
  workspace: string,
  _id: string,
  definition: string,
  runId: string,
): WorkflowRun {
  return createRun({
    id: runId,
    definition,
    trigger: 'turn.stopping',
    session: 'session-1',
    workspace,
    context: { name: 'auth' },
    steps: ['review'],
    now: 1_000,
  })
}

async function emitToolResult(
  host: ReturnType<typeof fakeHost>,
  name: string,
  callId: string,
  args: Record<string, unknown>,
  value?: unknown,
): Promise<void> {
  await host.emit(
    'tools/result',
    { agent: host.agent, callId, name, arguments: args },
    value === undefined
      ? { isError: false, content: [{ type: 'text', text: 'ok' }] }
      : { isError: false, content: [], value },
  )
}

function shellValue(workspace: string, exitCode = 0): Record<string, unknown> {
  return {
    kind: 'foreground',
    cwd: workspace,
    exitCode,
    signal: null,
    timedOut: false,
    aborted: false,
    timeoutMs: 120_000,
    stdout: { text: '', truncated: false },
    stderr: { text: '', truncated: false },
  }
}

async function emitPreStep(
  host: ReturnType<typeof fakeHost>,
  turn: number,
  step: number,
  text = 'work',
): Promise<void> {
  await emitPreStepMessages(host, turn, step, [
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] },
  ])
}

async function emitPreStepMessages(
  host: ReturnType<typeof fakeHost>,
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
    },
    async () => ({ kind: 'continue' }),
  )
}

async function waitForCloseReady(
  observer: ReturnType<typeof closeObserver>,
  turn: number,
  fromCount: number,
): Promise<void> {
  await waitUntil(
    () => observer.count('session-1', turn, 'ready') > fromCount,
    `turn ${String(turn)} close preparation ready`,
  )
}

async function timeoutFailures(workspace: string): Promise<WorkflowRun[]> {
  const runs = await listAuthenticatedRuns(workspace, auth())
  return runs.filter((run) => run.status === 'failed' && run.reason === TIMEOUT_REASON)
}

describe('turn-close regressions', () => {
  it('exhausts a cold pending submission against a tighter current bound and never expands it', async () => {
    const workspace = await tempWorkspace()
    const unregister = definitionsRegistry.register({
      source: 'turn-close-regressions',
      definitions: [reviewRule('review-limit-one', 1), reviewRule('review-limit-five', 5)],
    })
    DEFINITION_CLEANUPS.push(unregister)
    const observer = closeObserver()
    const host = fakeHost(workspace)
    apply(host.ctx as never, {}, observer.observers)
    try {
      await host.emit('agent/created', { agent: host.agent, source: 'fresh' })
      await writeRun(
        workspace,
        reviewRunFor(workspace, 'run-one', 'review-limit-one', 'run-limit-one'),
        auth(),
      )
      const stop = new AbortController()
      // Cold close: pending is submitted before any obligation is discovered.
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
      expect(pendingSteers(steerTexts(host.steers))).toHaveLength(1)
      expect(refusalSteers(steerTexts(host.steers))).toHaveLength(0)
      await waitForCloseReady(observer, 1, 0)
      // Consuming the prepared decision discovers maxBlocks 1 after one pending
      // diagnostic; only the actual refusal is charged against that budget.
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
      expect(steerTexts(host.steers)).toHaveLength(2)
      expect(pendingSteers(steerTexts(host.steers))).toHaveLength(1)
      expect(refusalSteers(steerTexts(host.steers))).toHaveLength(1)

      // A larger current obligation and a replacement preparation cannot restore capacity.
      await writeRun(
        workspace,
        reviewRunFor(workspace, 'run-five', 'review-limit-five', 'run-limit-five'),
        auth(),
      )
      const readyBeforeReplacement = observer.count('session-1', 1, 'ready')
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
      expect(steerTexts(host.steers)).toHaveLength(3)
      await waitForCloseReady(observer, 1, readyBeforeReplacement)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
      expect(steerTexts(host.steers)).toHaveLength(3)
      const five = await readAuthenticatedRun(workspace, 'run-limit-five', auth())
      expect(five?.status).toBe('running')
      expect(five?.steps[0]?.state).not.toBe('done')
      expect(five?.steps[0]?.state).not.toBe('cancelled')

      // The next turn starts with a fresh shared budget; the smaller obligation
      // is settled and only the larger maxBlocks 5 obligation still refuses.
      const one = await readAuthenticatedRun(workspace, 'run-limit-one', auth())
      if (one === undefined) throw new Error('the maxBlocks 1 run is missing')
      await writeRun(workspace, setRunStatus(one, 'cancelled', 2_000), auth())
      await emitPreStep(host, 2, 1, 'next')
      const turnTwoStart = host.steers.length
      const readyBeforeTurnTwo = observer.count('session-1', 2, 'ready')
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
      expect(steerTexts(host.steers).slice(turnTwoStart)).toEqual([
        'workflows state is being prepared automatically; close preparation is automatic and no action is needed. Continue any already-authorized repair work or finish your response. Concrete repair or operator guidance comes from the settled review disposition.',
      ])
      await waitForCloseReady(observer, 2, readyBeforeTurnTwo)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
      expect(refusalSteers(steerTexts(host.steers).slice(turnTwoStart))).toHaveLength(1)
      // The first actual refusal fixes the fresh turn's cap from its maxBlocks 5.
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const previousReady = observer.count('session-1', 2, 'ready')
        await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
        if (observer.count('session-1', 2, 'ready') === previousReady) {
          await waitForCloseReady(observer, 2, previousReady)
        }
        await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
      }
      const turnTwo = steerTexts(host.steers).slice(turnTwoStart)
      expect(refusalSteers(turnTwo)).toHaveLength(5)
      expect(pendingSteers(turnTwo).length).toBeGreaterThan(0)
    } finally {
      host.dispose()
    }
  }, 30_000)

  it('keeps a timed-out code-writing turn bound failures visible across an empty turn and fresh work', async () => {
    const workspace = await tempWorkspace()
    const change = join(workspace, 'openspec', 'changes', 'auth')
    await mkdir(join(change, 'specs', 'auth'), { recursive: true })
    for (const file of ['proposal.md', 'design.md', 'tasks.md']) {
      await writeFile(join(change, file), '# artifact\n', 'utf8')
    }
    await writeFile(join(change, 'specs', 'auth', 'spec.md'), '# spec\n', 'utf8')
    const observer = closeObserver()
    const host = fakeHost(workspace)
    apply(
      host.ctx as never,
      { verify: { commands: ['pnpm check'] }, reviewAutostart: false },
      observer.observers,
    )
    const realSetTimeout = globalThis.setTimeout
    const stop = new AbortController()
    let release: (() => Promise<void>) | undefined
    try {
      await host.emit('agent/created', { agent: host.agent, source: 'fresh' })
      await writeRun(
        workspace,
        createRun({
          id: 'run-review-due',
          definition: 'spec-review',
          trigger: 'turn.stopping',
          session: 'session-1',
          workspace,
          context: { name: 'auth' },
          steps: ['review'],
          now: 1_000,
        }),
        auth(),
      )
      await host.emit(
        'agent/pre-step',
        {
          agent: host.agent,
          turn: 1,
          step: 1,
          messages: [
            {
              role: 'user',
              source: { kind: 'user' },
              content: [{ type: 'text', text: 'write code' }],
            },
          ],
          signal: stop.signal,
        },
        async () => ({ kind: 'continue' }),
      )
      for (let index = 0; index < 4; index += 1) {
        await emitToolResult(
          host,
          index === 0 ? 'write' : 'read',
          `call-${String(index)}`,
          index === 0
            ? { file_path: 'src/app.ts', content: 'export const app = 1\n' }
            : { file_path: 'notes.md' },
        )
      }
      const journalPath = join(workspace, '.dsh', 'workflows', 'events', 'session-1.jsonl')
      await waitUntil(async () => {
        const text = await readFile(journalPath, 'utf8').catch(() => '')
        return text.split('\n').filter((line) => line.includes('"kind":"tools/result"')).length >= 4
      }, 'turn 1 tool observations')

      release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      })
      try {
        await host.emit('agent/turn-stopping', {
          agent: host.agent,
          turn: 1,
          signal: stop.signal,
        })
        expect(pendingSteers(steerTexts(host.steers))).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(120_500)
        await new Promise((resolve) => realSetTimeout(resolve, 100))
        expect(
          steerTexts(host.steers).filter((text) => text.includes('close preparation timeout')),
        ).toHaveLength(1)
        const lines = (await readFile(journalPath, 'utf8'))
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as { kind?: string })
        expect(lines.filter((line) => line.kind === 'agent/turn-close-timeout')).toHaveLength(1)
        expect((await timeoutFailures(workspace)).map((run) => run.definition.id)).toEqual([])
        // Ending turn 1 by starting the empty turn 2 finalizes the captured
        // obligations; admission is still held, so persistence is queued.
        await host.emit(
          'agent/pre-step',
          {
            agent: host.agent,
            turn: 2,
            step: 1,
            messages: [],
            signal: new AbortController().signal,
          },
          async () => ({ kind: 'continue' }),
        )
        await vi.advanceTimersByTimeAsync(100)
      } finally {
        await release().catch(() => undefined)
        release = undefined
        vi.useRealTimers()
      }
      await waitUntil(
        async () => (await timeoutFailures(workspace)).length === 2,
        'queued timeout failures to persist',
      )
      const original = await timeoutFailures(workspace)
      expect(original.map((run) => run.definition.id).sort()).toEqual(['retro', 'verify'])
      for (const run of original) {
        expect(run.session).toBe('session-1')
        expect(run.dedupeKey).toContain('\u0000turn\u0000session-1\u00001')
        expect(run.steps.length).toBeGreaterThan(0)
        expect(run.steps.every((step) => step.state === 'failed')).toBe(true)
        expect(run.steps.every((step) => step.reason === TIMEOUT_REASON)).toBe(true)
        expect(run.steps.every((step) => step.evidence === undefined)).toBe(true)
        expect(run.violations ?? []).toHaveLength(0)
        expect(run.context.originTurn).toBe(1)
        expect(run.context.originSession).toBe('session-1')
        const applicability = run.context.applicability as {
          kind?: string
          toolCalls?: number
          written?: number
          lastWriteAt?: number
        }
        const evidence = run.context.evidence as {
          checkpointPresent?: boolean
          lastWriteAt?: number | null
          lastCheckAt?: number | null
        }
        expect(applicability.kind).toBe(
          run.definition.id === 'retro' ? 'checkpoint-required' : 'code-write',
        )
        if (run.definition.id === 'retro') {
          expect(String(run.context.checkpoint)).toMatch(/\/1\.json$/u)
          expect(applicability.toolCalls).toBeGreaterThanOrEqual(4)
          expect(applicability.written).toBeGreaterThanOrEqual(1)
          expect(evidence.checkpointPresent).toBe(false)
        } else {
          expect(applicability.lastWriteAt).toBeTypeOf('number')
        }
        expect(evidence.lastWriteAt).toBeTypeOf('number')
        expect(evidence.lastCheckAt).toBeNull()
      }
      const originalRest = JSON.stringify(original)

      // The next turn closes with no tools or writes: the old failures stay
      // unchanged and are not re-opened or duplicated, while the review stays due.
      const turnTwoStart = host.steers.length
      const readyTurnTwo = observer.count('session-1', 2, 'ready')
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
      await waitForCloseReady(observer, 2, readyTurnTwo)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
      await waitUntil(
        () => refusalSteers(steerTexts(host.steers).slice(turnTwoStart)).length > 0,
        'review refusal on the empty turn',
      )
      const turnTwoTexts = steerTexts(host.steers).slice(turnTwoStart)
      expect(refusalSteers(turnTwoTexts).some((text) => text.includes('spec-review'))).toBe(true)
      expect(turnTwoTexts.some((text) => text.includes('close preparation timeout'))).toBe(false)
      expect(turnTwoTexts.some((text) => text.includes('work_checkpoint'))).toBe(false)
      expect(turnTwoTexts.some((text) => text.includes('verification command'))).toBe(false)
      expect(JSON.stringify(await timeoutFailures(workspace))).toBe(originalRest)
      expect((await timeoutFailures(workspace)).length).toBe(2)
      const afterEmpty = await listAuthenticatedRuns(workspace, auth())
      expect(
        afterEmpty.filter((run) => run.definition.id === 'retro' || run.definition.id === 'verify'),
      ).toHaveLength(2)
      const review = await readAuthenticatedRun(workspace, 'run-review-due', auth())
      expect(review).toBeDefined()
      expect(review?.status).not.toBe('completed')
      expect(review?.status).not.toBe('cancelled')
      expect(review?.steps[0]?.state).not.toBe('done')
      expect(review?.steps[0]?.state).not.toBe('cancelled')

      // Later genuine work creates fresh obligations, and later checkpoint and
      // verification evidence cannot satisfy the originating turn's failures.
      await emitPreStep(host, 3, 1, 'new work')
      for (let index = 0; index < 4; index += 1) {
        await emitToolResult(
          host,
          index === 0 ? 'write' : 'read',
          `turn3-call-${String(index)}`,
          index === 0
            ? { file_path: 'src/app.ts', content: 'export const app = 2\n' }
            : { file_path: 'notes.md' },
        )
      }
      await waitUntil(async () => {
        const text = await readFile(journalPath, 'utf8').catch(() => '')
        return text.split('\n').filter((line) => line.includes('"kind":"tools/result"')).length >= 8
      }, 'turn 3 tool observations')
      await emitToolResult(host, 'work_checkpoint', 'turn3-checkpoint', {})
      const shellOk = {
        kind: 'foreground',
        cwd: workspace,
        exitCode: 0,
        signal: null,
        timedOut: false,
        aborted: false,
        timeoutMs: 120_000,
        stdout: { text: '', truncated: false },
        stderr: { text: '', truncated: false },
      }
      await emitToolResult(host, 'pwsh', 'turn3-verify', { command: 'pnpm check' }, shellOk)
      const readyTurnThree = observer.count('session-1', 3, 'ready')
      const turnThreeStart = host.steers.length
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 3 })
      await waitForCloseReady(observer, 3, readyTurnThree)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 3 })
      const turnThreeTexts = steerTexts(host.steers).slice(turnThreeStart)
      expect(turnThreeTexts.some((text) => text.includes('close preparation timeout'))).toBe(false)
      // The old originating-turn failures remain unchanged and are not duplicated.
      const afterWork = await timeoutFailures(workspace)
      expect(afterWork).toHaveLength(2)
      expect(JSON.stringify(afterWork)).toBe(originalRest)
      const allRuns = await listAuthenticatedRuns(workspace, auth())
      const fresh = allRuns.filter(
        (run) =>
          (run.definition.id === 'retro' || run.definition.id === 'verify') &&
          run.id !== original[0]?.id &&
          run.id !== original[1]?.id,
      )
      expect(fresh.map((run) => run.definition.id).sort()).toEqual(['retro', 'verify'])
      for (const run of fresh) {
        expect(run.dedupeKey).toContain('\u0000turn\u0000session-1\u00003')
        expect(run.status).not.toBe('cancelled')
        expect(run.reason).not.toBe(TIMEOUT_REASON)
      }
      // The fresh verification satisfied only the later turn's obligation.
      expect(fresh.find((run) => run.definition.id === 'verify')?.status).toBe('completed')
      // The earlier turn's failures stay exactly once and unchanged.
      expect(JSON.stringify(await timeoutFailures(workspace))).toBe(originalRest)
    } finally {
      if (release !== undefined) await release().catch(() => undefined)
      vi.useRealTimers()
      host.dispose()
    }
  }, 40_000)

  it('delivers no late timeout warning after Stop or after the turn has ended', async () => {
    for (const mode of ['stop', 'ended'] as const) {
      const workspace = await tempWorkspace()
      const observer = closeObserver()
      const host = fakeHost(workspace)
      apply(host.ctx as never, {}, observer.observers)
      const realSetTimeout = globalThis.setTimeout
      const stop = new AbortController()
      let release: (() => Promise<void>) | undefined
      try {
        await emitPreStep(host, 1, 1, 'work')
        release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
        vi.useFakeTimers({
          toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
        })
        try {
          const turnStopping = host.listeners.get('agent/turn-stopping')?.at(-1)
          expect(turnStopping).toBeDefined()
          turnStopping?.({ agent: host.agent, turn: 1, signal: stop.signal })
          expect(pendingSteers(steerTexts(host.steers))).toHaveLength(1)
          if (mode === 'stop') {
            stop.abort()
          } else {
            await host.emit(
              'agent/pre-step',
              {
                agent: host.agent,
                turn: 2,
                step: 1,
                messages: [],
                signal: new AbortController().signal,
              },
              async () => ({ kind: 'continue' }),
            )
          }
          await vi.advanceTimersByTimeAsync(31_000)
          await new Promise((resolve) => realSetTimeout(resolve, 100))
        } finally {
          await release().catch(() => undefined)
          release = undefined
          vi.useRealTimers()
        }
        await new Promise((resolve) => realSetTimeout(resolve, 50))
        const journalText = await readFile(
          join(workspace, '.dsh', 'workflows', 'events', 'session-1.jsonl'),
          'utf8',
        ).catch(() => '')
        expect(journalText, mode).not.toContain('agent/turn-close-timeout')
        expect(
          steerTexts(host.steers).filter((text) => text.includes('close preparation timeout')),
          mode,
        ).toHaveLength(0)
        expect(await timeoutFailures(workspace), mode).toHaveLength(0)
      } finally {
        if (release !== undefined) await release().catch(() => undefined)
        vi.useRealTimers()
        host.dispose()
      }
    }
  }, 20_000)

  it('keeps one deadline for read-only steps and names the blocking ticket at expiry', async () => {
    const workspace = await tempWorkspace()
    const observer = closeObserver()
    const host = fakeHost(workspace)
    apply(
      host.ctx as never,
      { verify: { commands: ['pnpm check'] }, reviewAutostart: false },
      observer.observers,
    )
    const realSetTimeout = globalThis.setTimeout
    const stop = new AbortController()
    let release: (() => Promise<void>) | undefined
    try {
      await emitPreStep(host, 1, 1, 'work')
      await emitToolResult(host, 'write', 'seed-write', {
        file_path: 'src/app.ts',
        content: 'export const app = 1\n',
      })
      for (let index = 0; index < 3; index += 1) {
        await emitToolResult(host, 'read', `seed-read-${String(index)}`, {
          file_path: 'notes.md',
        })
      }
      const journalPath = join(workspace, '.dsh', 'workflows', 'events', 'session-1.jsonl')
      await waitUntil(async () => {
        const text = await readFile(journalPath, 'utf8').catch(() => '')
        return text.split('\n').filter((line) => line.includes('"kind":"tools/result"')).length >= 4
      }, 'seeded tool observations')
      release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      })
      try {
        const turnStopping = host.listeners.get('agent/turn-stopping')?.at(-1)
        expect(turnStopping).toBeDefined()
        await host.emit('agent/turn-stopping', {
          agent: host.agent,
          turn: 1,
          signal: stop.signal,
        })
        const pending = pendingSteers(steerTexts(host.steers))
        expect(pending).toHaveLength(1)
        expect(pending[0]).toContain('close preparation is automatic')
        expect(pending[0]).toContain('no action is needed')
        expect(pending[0]).not.toContain('retry close')
        expect(pending[0]).not.toContain('workflows start')
        expect(pending[0]).not.toContain('tool call')
        await vi.advanceTimersByTimeAsync(20_000)
        await emitToolResult(host, 'read', 'read-only-call', { file_path: 'notes.md' })
        await host.emit(
          'agent/pre-step',
          {
            agent: host.agent,
            turn: 1,
            step: 2,
            messages: [],
            signal: stop.signal,
          },
          async () => ({ kind: 'continue' }),
        )
        turnStopping?.({ agent: host.agent, turn: 1, signal: stop.signal })
        expect(observer.count('session-1', 1, 'started')).toBe(1)
        expect(observer.count('session-1', 1, 'superseded')).toBe(0)
        expect(observer.count('session-1', 1, 'ready')).toBe(0)
        expect(observer.count('session-1', 1, 'failed')).toBe(0)
        expect(pendingSteers(steerTexts(host.steers))).toHaveLength(2)
        await vi.advanceTimersByTimeAsync(9_000)
        expect(
          steerTexts(host.steers).filter((text) =>
            text.includes('workflows close preparation timeout'),
          ),
        ).toHaveLength(0)
        await vi.advanceTimersByTimeAsync(2_000)
        await new Promise((resolve) => realSetTimeout(resolve, 100))
        const warnings = steerTexts(host.steers).filter((text) =>
          text.includes('workflows close preparation timeout'),
        )
        expect(warnings).toHaveLength(1)
        expect(warnings[0]).toContain('after 30s')
        expect(warnings[0]).toContain('30 seconds')
        expect(warnings[0]).not.toContain('120 seconds')
        expect(warnings[0]).toContain('oldest incomplete significant record ticket')
        expect(warnings[0]).not.toContain('retry close')
        expect(warnings[0]).not.toContain('workflows start')
        expect(observer.count('session-1', 1, 'started')).toBe(1)
        expect(observer.count('session-1', 1, 'failed')).toBe(1)
      } finally {
        await release().catch(() => undefined)
        release = undefined
        vi.useRealTimers()
      }
      await new Promise((resolve) => realSetTimeout(resolve, 100))
      const health = JSON.parse(
        await readFile(join(workspace, '.dsh', 'workflows', 'health.json'), 'utf8'),
      ) as {
        closeWarning?: {
          timeoutMs?: number
          reason?: string
          queueWaitMs?: number
          blockingTicket?: { ticket?: number; kind?: string; ageMs?: number } | null
        }
      }
      expect(health.closeWarning?.timeoutMs).toBe(30_000)
      expect(health.closeWarning?.queueWaitMs).toBeGreaterThan(0)
      expect(health.closeWarning?.reason).toContain('30 seconds')
      expect(health.closeWarning?.reason).not.toContain('120 seconds')
      expect(String(health.closeWarning?.reason).length).toBeLessThanOrEqual(300)
      expect(health.closeWarning?.blockingTicket).toMatchObject({
        kind: expect.any(String),
        ageMs: expect.any(Number),
      })
      expect(health.closeWarning?.blockingTicket?.ticket).toBeGreaterThanOrEqual(0)
    } finally {
      if (release !== undefined) await release().catch(() => undefined)
      vi.useRealTimers()
      host.dispose()
    }
  }, 30_000)

  it('starts fresh preparation after a genuine source repair during a pending close', async () => {
    const workspace = await tempWorkspace()
    const observer = closeObserver()
    const host = fakeHost(workspace)
    apply(host.ctx as never, { reviewAutostart: false }, observer.observers)
    let release: (() => Promise<void>) | undefined
    try {
      await emitPreStep(host, 1, 1, 'work')
      release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
      await host.emit('agent/turn-stopping', {
        agent: host.agent,
        turn: 1,
        signal: new AbortController().signal,
      })
      expect(pendingSteers(steerTexts(host.steers))).toHaveLength(1)
      expect(observer.count('session-1', 1, 'started')).toBe(1)
      // Deliver the actual pending steer as the next model step so the handler
      // recognizes a real synthetic continuation before the source repair.
      await emitPreStepMessages(host, 1, 2, [host.steers.at(-1)])
      const decision = await host.emit(
        'tools/pre-execute',
        {
          agent: host.agent,
          callId: 'repair-write',
          name: 'write',
          arguments: { file_path: 'src/app.ts', content: 'export const fixed = true\n' },
        },
        async () => ({ kind: 'continue' }),
      )
      expect(decision).toEqual({ kind: 'continue' })
      await emitToolResult(host, 'write', 'repair-write', {
        file_path: 'src/app.ts',
        content: 'export const fixed = true\n',
      })
      await host.emit('agent/turn-stopping', {
        agent: host.agent,
        turn: 1,
        signal: new AbortController().signal,
      })
      expect(pendingSteers(steerTexts(host.steers))).toHaveLength(2)
      expect(observer.count('session-1', 1, 'started')).toBe(2)
      expect(observer.count('session-1', 1, 'superseded')).toBeGreaterThanOrEqual(1)
      await release()
      release = undefined
      await waitForCloseReady(observer, 1, 0)
    } finally {
      if (release !== undefined) await release().catch(() => undefined)
      host.dispose()
    }
  }, 20_000)

  it('re-checks checkpoint applicability inside the original close deadline', async () => {
    const workspace = await tempWorkspace()
    const observer = closeObserver()
    const host = fakeHost(workspace)
    apply(
      host.ctx as never,
      { verify: { commands: ['pnpm check'] }, reviewAutostart: false },
      observer.observers,
    )
    const realSetTimeout = globalThis.setTimeout
    const stop = new AbortController()
    let release: (() => Promise<void>) | undefined
    try {
      await emitPreStep(host, 1, 1, 'work')
      await emitToolResult(host, 'write', 'seed-write', {
        file_path: 'src/app.ts',
        content: 'export const app = 1\n',
      })
      await emitToolResult(host, 'read', 'seed-read-1', { file_path: 'notes.md' })
      await emitToolResult(host, 'read', 'seed-read-2', { file_path: 'notes.md' })
      const journalPath = join(workspace, '.dsh', 'workflows', 'events', 'session-1.jsonl')
      await waitUntil(async () => {
        const text = await readFile(journalPath, 'utf8').catch(() => '')
        return text.split('\n').filter((line) => line.includes('"kind":"tools/result"')).length >= 3
      }, 'three tool observations')
      release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      })
      try {
        await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
        expect(pendingSteers(steerTexts(host.steers))).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(10_000)
        // The fourth read crosses the checkpoint-required threshold without renewing the close.
        await emitToolResult(host, 'read', 'threshold-read', { file_path: 'notes.md' })
        await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
        await vi.advanceTimersByTimeAsync(19_000)
        expect(
          steerTexts(host.steers).filter((text) =>
            text.includes('workflows close preparation timeout'),
          ),
        ).toHaveLength(0)
        await vi.advanceTimersByTimeAsync(2_000)
        await new Promise((resolve) => realSetTimeout(resolve, 100))
        expect(
          steerTexts(host.steers).filter((text) =>
            text.includes('workflows close preparation timeout'),
          ),
        ).toHaveLength(1)
      } finally {
        await release().catch(() => undefined)
        release = undefined
        vi.useRealTimers()
      }
    } finally {
      if (release !== undefined) await release().catch(() => undefined)
      vi.useRealTimers()
      host.dispose()
    }
  }, 30_000)

  it('retains a newly applicable retro obligation after the close deadline expired', async () => {
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    apply(host.ctx as never, { reviewAutostart: false })
    const realSetTimeout = globalThis.setTimeout
    const stop = new AbortController()
    let release: (() => Promise<void>) | undefined
    try {
      await emitPreStep(host, 1, 1, 'work')
      await emitToolResult(host, 'write', 'seed-write', {
        file_path: 'src/app.ts',
        content: 'export const app = 1\n',
      })
      await emitToolResult(host, 'read', 'seed-read-1', { file_path: 'notes.md' })
      await emitToolResult(host, 'read', 'seed-read-2', { file_path: 'notes.md' })
      const journalPath = join(workspace, '.dsh', 'workflows', 'events', 'session-1.jsonl')
      await waitUntil(async () => {
        const text = await readFile(journalPath, 'utf8').catch(() => '')
        return text.split('\n').filter((line) => line.includes('"kind":"tools/result"')).length >= 3
      }, 'three tool observations')
      release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      })
      try {
        await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
        expect(pendingSteers(steerTexts(host.steers))).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(30_100)
        await new Promise((resolve) => realSetTimeout(resolve, 100))
        expect(
          steerTexts(host.steers).filter((text) =>
            text.includes('workflows close preparation timeout'),
          ),
        ).toHaveLength(1)
        // The fourth call happens only after expiry: retro becomes applicable
        // and must join the retained outcome without another warning or deadline.
        await emitToolResult(host, 'read', 'post-expiry-read', { file_path: 'notes.md' })
        await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
        expect(pendingSteers(steerTexts(host.steers))).toHaveLength(1)
        expect(
          steerTexts(host.steers).filter((text) =>
            text.includes('workflows close preparation timeout'),
          ),
        ).toHaveLength(1)
      } finally {
        await release().catch(() => undefined)
        release = undefined
        vi.useRealTimers()
      }
      await new Promise((resolve) => realSetTimeout(resolve, 100))
      await host.emit('agent/status', { agent: host.agent, status: 'idle' })
      await waitUntil(async () => {
        const runs = await listAuthenticatedRuns(workspace, auth())
        return runs.some((run) => run.definition.id === 'retro' && run.reason === TIMEOUT_REASON)
      }, 'post-expiry retro timeout failure')
      const runs = await listAuthenticatedRuns(workspace, auth())
      const retro = runs.filter((run) => run.definition.id === 'retro')
      expect(retro).toHaveLength(1)
      expect(retro[0]?.status).toBe('failed')
      expect(retro[0]?.reason).toBe(TIMEOUT_REASON)
      expect(
        steerTexts(host.steers).filter((text) =>
          text.includes('workflows close preparation timeout'),
        ),
      ).toHaveLength(1)
    } finally {
      if (release !== undefined) await release().catch(() => undefined)
      vi.useRealTimers()
      host.dispose()
    }
  }, 30_000)

  it('does not renew close preparation for arithmetic, read-only or failed Git, but refreshes on a confirmed commit', async () => {
    const workspace = await tempWorkspace()
    const observer = closeObserver()
    const host = fakeHost(workspace)
    apply(host.ctx as never, { reviewAutostart: false }, observer.observers)
    let release: (() => Promise<void>) | undefined
    try {
      await emitPreStep(host, 1, 1, 'work')
      release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
      const stop = new AbortController()
      const attempt = async (): Promise<void> => {
        await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      await attempt()
      expect(observer.count('session-1', 1, 'started')).toBe(1)
      await emitToolResult(
        host,
        'bash',
        'arith',
        { command: 'echo $(( 2 > 1 ))' },
        shellValue(workspace, 0),
      )
      await attempt()
      expect(observer.count('session-1', 1, 'started')).toBe(1)
      await emitToolResult(
        host,
        'pwsh',
        'status',
        { command: 'git status' },
        shellValue(workspace, 0),
      )
      await attempt()
      expect(observer.count('session-1', 1, 'started')).toBe(1)
      await emitToolResult(
        host,
        'pwsh',
        'failed-commit',
        { command: 'git commit -m "repair"' },
        shellValue(workspace, 1),
      )
      await attempt()
      expect(observer.count('session-1', 1, 'started')).toBe(1)
      await emitToolResult(
        host,
        'pwsh',
        'dry-run',
        { command: 'git commit --dry-run -m "repair"' },
        shellValue(workspace, 0),
      )
      await attempt()
      expect(observer.count('session-1', 1, 'started')).toBe(1)
      await emitToolResult(
        host,
        'pwsh',
        'commit',
        { command: 'git commit -m "repair"' },
        shellValue(workspace, 0),
      )
      await attempt()
      expect(observer.count('session-1', 1, 'started')).toBe(2)
      expect(observer.count('session-1', 1, 'superseded')).toBeGreaterThanOrEqual(1)
    } finally {
      if (release !== undefined) await release().catch(() => undefined)
      host.dispose()
    }
  }, 20_000)

  it('does not treat service notifications as genuine user input while preserving user-question replies', async () => {
    const workspace = await tempWorkspace()
    const observer = closeObserver()
    const host = fakeHost(workspace)
    apply(host.ctx as never, { reviewAutostart: false }, observer.observers)
    let release: (() => Promise<void>) | undefined
    try {
      await emitPreStep(host, 1, 1, 'work')
      release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
      const stop = new AbortController()
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
      expect(observer.count('session-1', 1, 'started')).toBe(1)
      await emitPreStepMessages(host, 1, 2, [
        {
          role: 'user',
          source: { kind: 'goal-continuity' },
          content: [{ type: 'text', text: 'Continue the active goal.' }],
        },
      ])
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
      expect(observer.count('session-1', 1, 'started')).toBe(1)
      expect(observer.count('session-1', 1, 'superseded')).toBe(0)
      await emitPreStepMessages(host, 1, 3, [
        {
          role: 'user',
          source: { kind: 'user-question-reply' },
          content: [{ type: 'text', text: 'Answered.' }],
        },
      ])
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
      await waitUntil(
        () => observer.count('session-1', 1, 'started') >= 2,
        'fresh preparation after user-question reply',
      )
    } finally {
      if (release !== undefined) await release().catch(() => undefined)
      host.dispose()
    }
  }, 20_000)

  it('keeps mandatory timeout diagnostics when a blocking ticket identity would trigger journal redaction', async () => {
    const workspace = await tempWorkspace()
    const observer = closeObserver()
    const host = fakeHost(workspace)
    apply(
      host.ctx as never,
      { verify: { commands: ['pnpm check'] }, reviewAutostart: false },
      observer.observers,
    )
    const realSetTimeout = globalThis.setTimeout
    const stop = new AbortController()
    let release: (() => Promise<void>) | undefined
    try {
      await emitPreStep(host, 1, 1, 'work')
      await emitToolResult(host, 'write', 'seed-write', {
        file_path: 'src/app.ts',
        content: 'export const app = 1\n',
      })
      for (let index = 0; index < 3; index += 1) {
        await emitToolResult(host, 'read', `seed-read-${String(index)}`, {
          file_path: 'notes.md',
        })
      }
      const journalPath = join(workspace, '.dsh', 'workflows', 'events', 'session-1.jsonl')
      await waitUntil(async () => {
        const text = await readFile(journalPath, 'utf8').catch(() => '')
        return text.split('\n').filter((line) => line.includes('"kind":"tools/result"')).length >= 4
      }, 'seeded tool observations')
      release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      })
      try {
        const turnStopping = host.listeners.get('agent/turn-stopping')?.at(-1)
        await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
        expect(pendingSteers(steerTexts(host.steers))).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(20_000)
        await emitToolResult(host, 'read', 'call-1 [secret],', { file_path: 'notes.md' })
        turnStopping?.({ agent: host.agent, turn: 1, signal: stop.signal })
        await vi.advanceTimersByTimeAsync(11_000)
        await new Promise((resolve) => realSetTimeout(resolve, 100))
        const warning = steerTexts(host.steers).find((text) =>
          text.includes('workflows close preparation timeout'),
        )
        expect(warning).toBeDefined()
        const records = (await readFile(journalPath, 'utf8'))
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as { kind?: string; summary?: string })
        const timeoutRecord = records.find((record) => record.kind === 'agent/turn-close-timeout')
        expect(timeoutRecord?.summary).not.toBe('[REDACTED PAYLOAD]')
        expect(timeoutRecord?.summary).toContain('30 seconds')
        expect(timeoutRecord?.summary).toContain('oldest incomplete significant record ticket')
      } finally {
        await release().catch(() => undefined)
        release = undefined
        vi.useRealTimers()
      }
    } finally {
      if (release !== undefined) await release().catch(() => undefined)
      vi.useRealTimers()
      host.dispose()
    }
  }, 30_000)
})
