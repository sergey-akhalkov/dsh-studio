import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { acquireFileLock } from '../../src/host/admission-lock.ts'
import { HostAuth } from '../../src/host/host-auth.ts'
import { apply } from '../../src/host/index.ts'
import {
  addViolation,
  createRun,
  listAuthenticatedRuns,
  readAuthenticatedRun,
  setRunStatus,
  settleStep,
  type WorkflowRun,
  writeRun,
} from '../../src/host/runs.ts'

type Listener = (...args: unknown[]) => unknown

const KEY = 'a'.repeat(64)
const TIMEOUT_REASON = 'unfulfilled (close preparation timeout)'
const WATERFALL_EVENTS = new Set(['agent/pre-step', 'tools/pre-execute', 'tools/execute'])
const TEMP_DIRECTORIES: string[] = []
const realSetTimeout = globalThis.setTimeout
const realNow = Date.now.bind(Date)
let now = 1_000

const heavyGate = vi.hoisted(() => ({
  armed: false,
  reached: false,
  wait: Promise.resolve(),
  release: () => {},
}))

vi.mock('../../src/host/runtime/worker-entry.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/host/runtime/worker-entry.ts')>()
  return {
    ...actual,
    executeHeavyTask: async (task: string, payload: unknown, signal?: AbortSignal) => {
      if (task === 'verified-history/load' && heavyGate.armed) {
        heavyGate.reached = true
        await heavyGate.wait
      }
      return actual.executeHeavyTask(task, payload, signal)
    },
  }
})

beforeEach(() => {
  now = 1_000
  process.env.DSH_WORKFLOWS_HOST_KEY = KEY
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  heavyGate.armed = false
  heavyGate.reached = false
  heavyGate.wait = Promise.resolve()
  heavyGate.release = () => {}
})

afterEach(async () => {
  heavyGate.armed = false
  heavyGate.release()
  vi.useRealTimers()
  vi.restoreAllMocks()
  delete process.env.DSH_WORKFLOWS_HOST_KEY
  for (const directory of TEMP_DIRECTORIES.splice(0)) {
    await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }).catch(
      () => undefined,
    )
  }
})

async function tempWorkspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-turn-close-repair-timeout-'))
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
  const deadline = realNow() + timeoutMs
  for (;;) {
    if (await predicate()) return
    if (realNow() > deadline) throw new Error(`timed out waiting for ${label}`)
    await new Promise((resolve) => realSetTimeout(resolve, 10))
  }
}

async function driveFakeTimers(
  predicate: () => boolean | Promise<boolean>,
  label: string,
  attempts = 400,
): Promise<void> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    await vi.advanceTimersByTimeAsync(50)
    await new Promise((resolve) => realSetTimeout(resolve, 15))
    if (await predicate()) return
  }
  throw new Error(`timed out driving fake timers for ${label}`)
}

async function emitToolResult(
  host: ReturnType<typeof fakeHost>,
  name: string,
  callId: string,
  args: Record<string, unknown>,
): Promise<void> {
  await host.emit(
    'tools/result',
    { agent: host.agent, callId, name, arguments: args },
    { isError: false, content: [{ type: 'text', text: 'ok' }] },
  )
}

async function timeoutFailures(workspace: string): Promise<WorkflowRun[]> {
  const runs = await listAuthenticatedRuns(workspace, auth())
  return runs.filter((run) => run.status === 'failed' && run.reason === TIMEOUT_REASON)
}

async function writeCodeTurn(
  host: ReturnType<typeof fakeHost>,
  workspace: string,
  signal: AbortSignal,
): Promise<void> {
  await host.emit('agent/created', { agent: host.agent, source: 'fresh' })
  await host.emit(
    'agent/pre-step',
    {
      agent: host.agent,
      turn: 1,
      step: 1,
      messages: [
        { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'write code' }] },
      ],
      signal,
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
}

async function emitIdle(host: ReturnType<typeof fakeHost>): Promise<void> {
  await host.emit('agent/status', { agent: host.agent, status: 'idle' })
}

describe('turn-close timeout repair', () => {
  it('cancels not-yet-expired timeout obligations on Stop before the deadline', async () => {
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    apply(host.ctx as never, { verify: { commands: ['pnpm check'] }, reviewAutostart: false })
    const stop = new AbortController()
    let release: (() => Promise<void>) | undefined
    try {
      await writeCodeTurn(host, workspace, stop.signal)
      release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      })
      try {
        const turnStopping = host.listeners.get('agent/turn-stopping')?.at(-1)
        expect(turnStopping).toBeDefined()
        turnStopping?.({ agent: host.agent, turn: 1, signal: stop.signal })
        expect(steerTexts(host.steers).some((text) => text.includes('being prepared'))).toBe(true)
        await vi.advanceTimersByTimeAsync(5)
        stop.abort()
        await vi.advanceTimersByTimeAsync(31_000)
        await new Promise((resolve) => realSetTimeout(resolve, 50))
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
      await new Promise((resolve) => realSetTimeout(resolve, 100))
      expect(await timeoutFailures(workspace)).toHaveLength(0)
      const journalText = await readFile(
        join(workspace, '.dsh', 'workflows', 'events', 'session-1.jsonl'),
        'utf8',
      ).catch(() => '')
      expect(journalText).not.toContain('agent/turn-close-timeout')
      expect(
        steerTexts(host.steers).filter((text) => text.includes('close preparation timeout')),
      ).toHaveLength(0)
    } finally {
      if (release !== undefined) await release().catch(() => undefined)
      vi.useRealTimers()
      host.dispose()
    }
  }, 30_000)

  it('finalizes on agent idle and drains after admission release without another event', async () => {
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    apply(host.ctx as never, { verify: { commands: ['pnpm check'] }, reviewAutostart: false })
    const stop = new AbortController()
    let release: (() => Promise<void>) | undefined
    try {
      await writeCodeTurn(host, workspace, stop.signal)
      release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      })
      try {
        const turnStopping = host.listeners.get('agent/turn-stopping')?.at(-1)
        turnStopping?.({ agent: host.agent, turn: 1, signal: stop.signal })
        await vi.advanceTimersByTimeAsync(120_500)
        await new Promise((resolve) => realSetTimeout(resolve, 100))
        expect(
          steerTexts(host.steers).filter((text) => text.includes('close preparation timeout')),
        ).toHaveLength(1)
        expect(await timeoutFailures(workspace)).toHaveLength(0)
        await emitIdle(host)
        await vi.advanceTimersByTimeAsync(100)
        expect(await timeoutFailures(workspace)).toHaveLength(0)
      } finally {
        await release().catch(() => undefined)
        release = undefined
        vi.useRealTimers()
      }
      await waitUntil(async () => (await timeoutFailures(workspace)).length === 2, 'idle drain')
      expect((await timeoutFailures(workspace)).map((run) => run.definition.id).sort()).toEqual([
        'retro',
        'verify',
      ])
      expect(
        steerTexts(host.steers).filter((text) => text.includes('close preparation timeout')),
      ).toHaveLength(1)
      const journalText = await readFile(
        join(workspace, '.dsh', 'workflows', 'events', 'session-1.jsonl'),
        'utf8',
      )
      expect(
        journalText.split('\n').filter((line) => line.includes('agent/turn-close-timeout')),
      ).toHaveLength(1)
    } finally {
      if (release !== undefined) await release().catch(() => undefined)
      vi.useRealTimers()
      host.dispose()
    }
  }, 30_000)

  it('finalizes expired obligations on an unchanged close after failed preparation', async () => {
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    apply(host.ctx as never, { verify: { commands: ['pnpm check'] }, reviewAutostart: false })
    const stop = new AbortController()
    let release: (() => Promise<void>) | undefined
    try {
      await writeCodeTurn(host, workspace, stop.signal)
      release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      })
      try {
        const turnStopping = host.listeners.get('agent/turn-stopping')?.at(-1)
        turnStopping?.({ agent: host.agent, turn: 1, signal: stop.signal })
        await vi.advanceTimersByTimeAsync(120_500)
        await new Promise((resolve) => realSetTimeout(resolve, 100))
        expect(
          steerTexts(host.steers).filter((text) => text.includes('close preparation timeout')),
        ).toHaveLength(1)
        expect(await timeoutFailures(workspace)).toHaveLength(0)
        turnStopping?.({ agent: host.agent, turn: 1, signal: stop.signal })
        await vi.advanceTimersByTimeAsync(100)
        expect(await timeoutFailures(workspace)).toHaveLength(0)
        await emitIdle(host)
        await vi.advanceTimersByTimeAsync(100)
      } finally {
        await release().catch(() => undefined)
        release = undefined
        vi.useRealTimers()
      }
      await waitUntil(
        async () => (await timeoutFailures(workspace)).length === 2,
        'unchanged drain',
      )
      expect(
        steerTexts(host.steers).filter((text) => text.includes('close preparation timeout')),
      ).toHaveLength(1)
    } finally {
      if (release !== undefined) await release().catch(() => undefined)
      vi.useRealTimers()
      host.dispose()
    }
  }, 30_000)

  it('delivers no late warning when the agent reaches idle before the deadline', async () => {
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    apply(host.ctx as never, { verify: { commands: ['pnpm check'] }, reviewAutostart: false })
    const stop = new AbortController()
    let release: (() => Promise<void>) | undefined
    try {
      await writeCodeTurn(host, workspace, stop.signal)
      release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      })
      try {
        const turnStopping = host.listeners.get('agent/turn-stopping')?.at(-1)
        turnStopping?.({ agent: host.agent, turn: 1, signal: stop.signal })
        await vi.advanceTimersByTimeAsync(5)
        await emitIdle(host)
        await release().catch(() => undefined)
        release = undefined
        await vi.advanceTimersByTimeAsync(31_000)
        await new Promise((resolve) => realSetTimeout(resolve, 50))
      } finally {
        if (release !== undefined) await release().catch(() => undefined)
        release = undefined
        vi.useRealTimers()
      }
      await new Promise((resolve) => realSetTimeout(resolve, 150))
      expect(await timeoutFailures(workspace)).toHaveLength(0)
      const journalText = await readFile(
        join(workspace, '.dsh', 'workflows', 'events', 'session-1.jsonl'),
        'utf8',
      ).catch(() => '')
      expect(journalText).not.toContain('agent/turn-close-timeout')
      expect(
        steerTexts(host.steers).filter((text) => text.includes('close preparation timeout')),
      ).toHaveLength(0)
    } finally {
      if (release !== undefined) await release().catch(() => undefined)
      vi.useRealTimers()
      host.dispose()
    }
  }, 30_000)

  it('merges timeout context into existing runs and preserves violations', async () => {
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    apply(host.ctx as never, { verify: { commands: ['pnpm check'] }, reviewAutostart: false })
    const stop = new AbortController()
    let release: (() => Promise<void>) | undefined
    try {
      await writeCodeTurn(host, workspace, stop.signal)
      const existingRetro = addViolation(
        setRunStatus(
          settleStep(
            settleStep(
              createRun({
                id: 'run-existing-retro',
                definition: 'retro',
                trigger: 'turn.stopping',
                session: 'session-1',
                workspace,
                context: { checkpoint: 'old-checkpoint', keep: 'retro-old' },
                steps: ['checkpoint', 'verify'],
                now: 900,
                dedupeKey: 'retro\u0000turn\u0000session-1\u00001',
              }),
              'checkpoint',
              'done',
              { at: 910 },
            ),
            'verify',
            'done',
            { at: 920 },
          ),
          'interrupted',
          930,
          'the session ended while this run was unfinished',
        ),
        'prior violation',
        { at: 940 },
      )
      await writeRun(workspace, existingRetro, auth())
      const existingVerify = setRunStatus(
        settleStep(
          createRun({
            id: 'run-existing-verify',
            definition: 'verify',
            trigger: 'turn.stopping',
            session: 'session-1',
            workspace,
            context: { old: 'verify-old' },
            steps: ['check'],
            now: 900,
            dedupeKey: 'verify\u0000turn\u0000session-1\u00001',
          }),
          'check',
          'done',
          { at: 910 },
        ),
        'completed',
        920,
      )
      await writeRun(workspace, existingVerify, auth())
      release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      })
      try {
        const turnStopping = host.listeners.get('agent/turn-stopping')?.at(-1)
        turnStopping?.({ agent: host.agent, turn: 1, signal: stop.signal })
        await vi.advanceTimersByTimeAsync(120_500)
        await new Promise((resolve) => realSetTimeout(resolve, 100))
        await emitIdle(host)
        await vi.advanceTimersByTimeAsync(100)
      } finally {
        await release().catch(() => undefined)
        release = undefined
        vi.useRealTimers()
      }
      await waitUntil(async () => (await timeoutFailures(workspace)).length === 2, 'existing merge')
      const runs = (await listAuthenticatedRuns(workspace, auth())).filter(
        (run) => run.definition.id === 'retro' || run.definition.id === 'verify',
      )
      expect(runs).toHaveLength(2)
      const retro = await readAuthenticatedRun(workspace, 'run-existing-retro', auth())
      const verify = await readAuthenticatedRun(workspace, 'run-existing-verify', auth())
      if (retro === undefined || verify === undefined) throw new Error('existing runs are missing')
      expect(retro.status).toBe('failed')
      expect(retro.reason).toBe(TIMEOUT_REASON)
      expect(retro.context.keep).toBe('retro-old')
      expect(retro.context.originTurn).toBe(1)
      expect((retro.context.applicability as { kind?: string }).kind).toBe('checkpoint-required')
      expect(retro.context.evidence).toBeDefined()
      expect(retro.violations?.map((violation) => violation.reason)).toContain('prior violation')
      expect(retro.steps.every((step) => step.state === 'failed')).toBe(true)
      expect(verify.status).toBe('failed')
      expect(verify.reason).toBe(TIMEOUT_REASON)
      expect(verify.context.old).toBe('verify-old')
      expect(verify.context.originTurn).toBe(1)
      expect((verify.context.applicability as { kind?: string }).kind).toBe('code-write')
      expect(verify.steps.every((step) => step.state === 'failed')).toBe(true)
    } finally {
      if (release !== undefined) await release().catch(() => undefined)
      vi.useRealTimers()
      host.dispose()
    }
  }, 30_000)

  it('keeps queued obligations on an incomplete history read and updates the existing run', async () => {
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    apply(host.ctx as never, { verify: { commands: ['pnpm check'] }, reviewAutostart: false })
    const stop = new AbortController()
    const runsDirectory = join(workspace, '.dsh', 'workflows', 'runs')
    const busyEntry = join(runsDirectory, 'zz-busy.json')
    let release: (() => Promise<void>) | undefined
    try {
      await writeCodeTurn(host, workspace, stop.signal)
      const existingVerify = createRun({
        id: 'run-incomplete-verify',
        definition: 'verify',
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace,
        context: { old: 'keep-me' },
        steps: ['check'],
        now: 900,
        dedupeKey: 'verify\u0000turn\u0000session-1\u00001',
      })
      await writeRun(workspace, existingVerify, auth())
      await mkdir(busyEntry, { recursive: true })
      release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      })
      try {
        const turnStopping = host.listeners.get('agent/turn-stopping')?.at(-1)
        turnStopping?.({ agent: host.agent, turn: 1, signal: stop.signal })
        await vi.advanceTimersByTimeAsync(120_500)
        await new Promise((resolve) => realSetTimeout(resolve, 100))
        await emitIdle(host)
        await release().catch(() => undefined)
        release = undefined
        for (let attempt = 0; attempt < 5; attempt += 1) {
          await vi.advanceTimersByTimeAsync(50)
          await new Promise((resolve) => realSetTimeout(resolve, 15))
        }
        expect(await timeoutFailures(workspace)).toHaveLength(0)
        await rm(busyEntry, { recursive: true, force: true })
        await driveFakeTimers(
          async () => (await timeoutFailures(workspace)).length === 2,
          'retry after read',
        )
      } finally {
        if (release !== undefined) await release().catch(() => undefined)
        release = undefined
        vi.useRealTimers()
      }
      const verifyRuns = (await listAuthenticatedRuns(workspace, auth())).filter(
        (run) => run.definition.id === 'verify',
      )
      expect(verifyRuns).toHaveLength(1)
      expect(verifyRuns[0]?.id).toBe('run-incomplete-verify')
      expect(verifyRuns[0]?.context.old).toBe('keep-me')
      expect(verifyRuns[0]?.context.originTurn).toBe(1)
      expect(verifyRuns[0]?.status).toBe('failed')
      const retroRuns = (await listAuthenticatedRuns(workspace, auth())).filter(
        (run) => run.definition.id === 'retro',
      )
      expect(retroRuns).toHaveLength(1)
      expect(retroRuns[0]?.status).toBe('failed')
    } finally {
      if (release !== undefined) await release().catch(() => undefined)
      vi.useRealTimers()
      host.dispose()
    }
  }, 30_000)

  it('delivers an established independent refusal while the optional prompt refresh is unfinished', async () => {
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    apply(host.ctx as never, { verify: { commands: ['pnpm check'] }, reviewAutostart: false })
    const stop = new AbortController()
    const checkpointPath = `.dsh/work-checkpoints/${createHash('sha256')
      .update('session-1')
      .digest('hex')
      .slice(0, 16)}/1.json`
    const journalPath = join(workspace, '.dsh', 'workflows', 'events', 'session-1.jsonl')
    let releaseOpen: (() => void) | undefined
    try {
      await host.emit('agent/created', { agent: host.agent, source: 'fresh' })
      await host.emit(
        'agent/pre-step',
        {
          agent: host.agent,
          turn: 1,
          step: 1,
          messages: [],
          signal: stop.signal,
        },
        async () => ({ kind: 'continue' }),
      )
      await waitUntil(async () => {
        const text = await readFile(journalPath, 'utf8').catch(() => '')
        return (
          text.split('\n').filter((line) => line.includes('"kind":"agent/pre-step"')).length >= 1
        )
      }, 'pre-step journal records')
      await new Promise((resolve) => realSetTimeout(resolve, 200))
      await mkdir(join(workspace, '.dsh', 'work-checkpoints', checkpointPath.split('/')[2] ?? ''), {
        recursive: true,
      })
      await writeFile(
        join(workspace, checkpointPath),
        JSON.stringify({
          checkpoint: 'checkpoint-1-aaaaaaaa',
          outcome: 'done',
          turn: 1,
          lanes: [],
          next: 'continue',
        }),
        'utf8',
      )
      const staleRetro = setRunStatus(
        settleStep(
          settleStep(
            createRun({
              id: 'run-stale-retro',
              definition: 'retro',
              trigger: 'turn.stopping',
              session: 'session-1',
              workspace,
              context: { checkpoint: checkpointPath },
              steps: ['checkpoint', 'verify'],
              now: 1_500,
            }),
            'checkpoint',
            'done',
            { at: 1_600 },
          ),
          'verify',
          'done',
          { at: 1_650 },
        ),
        'completed',
        1_700,
      )
      await writeRun(workspace, staleRetro, auth())
      heavyGate.wait = new Promise<void>((resolve) => {
        releaseOpen = resolve
      })
      heavyGate.reached = false
      heavyGate.armed = true
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      })
      try {
        const turnStopping = host.listeners.get('agent/turn-stopping')?.at(-1)
        const nextAttempt = (): {
          agent: typeof host.agent
          turn: number
          signal: AbortSignal
        } => ({
          agent: host.agent,
          turn: 1,
          signal: stop.signal,
        })
        turnStopping?.(nextAttempt())
        await vi.advanceTimersByTimeAsync(1)
        await waitUntil(() => heavyGate.reached, 'refresh read gate')
        const persisted = await readAuthenticatedRun(workspace, 'run-stale-retro', auth())
        expect(persisted?.turnBlocks).toBe(1)
        await vi.advanceTimersByTimeAsync(31_000)
        await new Promise((resolve) => realSetTimeout(resolve, 100))
        const refusalText = (texts: readonly string[]): string[] =>
          texts.filter((text) =>
            text.includes('the checkpoint is older than the configured step interval'),
          )
        expect(
          steerTexts(host.steers).filter((text) => text.includes('close preparation timeout')),
        ).toHaveLength(0)
        expect(refusalText(steerTexts(host.steers))).toHaveLength(0)
        expect(heavyGate.reached).toBe(true)
        // Reaching the decision does not wait for the optional refresh: the
        // next close consumes and delivers the established refusal now.
        turnStopping?.(nextAttempt())
        await new Promise((resolve) => realSetTimeout(resolve, 50))
        expect(refusalText(steerTexts(host.steers))).toHaveLength(1)
        releaseOpen?.()
        releaseOpen = undefined
        await new Promise((resolve) => realSetTimeout(resolve, 150))
      } finally {
        heavyGate.armed = false
        releaseOpen?.()
        releaseOpen = undefined
        vi.useRealTimers()
      }
      const texts = steerTexts(host.steers)
      expect(texts.filter((text) => text.includes('close preparation timeout'))).toHaveLength(0)
      expect(
        texts.filter((text) =>
          text.includes('the checkpoint is older than the configured step interval'),
        ),
      ).toHaveLength(1)
      const journalText = await readFile(journalPath, 'utf8').catch(() => '')
      expect(
        journalText.split('\n').filter((line) => line.includes('agent/turn-close-timeout')),
      ).toHaveLength(0)
    } finally {
      heavyGate.armed = false
      releaseOpen?.()
      vi.useRealTimers()
      host.dispose()
    }
  }, 30_000)
})
