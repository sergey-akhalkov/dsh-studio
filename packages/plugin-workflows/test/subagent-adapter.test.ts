import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SubagentRuntime } from '@deepseek-ai/dsh-subagent'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { classifyFailure } from '../src/host/review-queue.ts'
import {
  type ReviewRoleEntry,
  restoreReviewRoleThread,
  writeReviewRole,
} from '../src/host/review-roles.ts'
import { hostSubagentRunner, isContinuableProvider } from '../src/host/subagent-adapter.ts'

const roleReadHook = vi.hoisted(() => ({
  gate: undefined as Promise<void> | undefined,
  onRead: undefined as (() => void) | undefined,
}))

vi.mock('../src/host/review-roles.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/host/review-roles.ts')>()
  return {
    ...actual,
    readReviewRole: async (
      ...args: Parameters<typeof actual.readReviewRole>
    ): ReturnType<typeof actual.readReviewRole> => {
      roleReadHook.onRead?.()
      if (roleReadHook.gate !== undefined) await roleReadHook.gate
      return actual.readReviewRole(...args)
    },
  }
})

interface Captured {
  spec: Record<string, unknown>
  disposed: number
}

function fakeRuntime(
  captured: Captured,
  result: Promise<{
    stopReason: string
    output: Array<{ type: string; text: string }>
    diagnostic?: string
  }>,
): SubagentRuntime {
  return {
    getProvider: () => ({ name: 'codex-subagent', capabilities: { agentOptions: true } }),
    startActivation: async (spec: Record<string, unknown>) => {
      captured.spec = spec
      return {
        childId: 'child-1',
        name: 'child',
        result,
        dispose: async () => {
          captured.disposed += 1
        },
      }
    },
  } as unknown as SubagentRuntime
}

const agent = { session: { id: 'session-1' } } as unknown as Agent

describe('host subagent adapter', () => {
  it('forwards the label, provider options, cwd, and delivery', async () => {
    const captured: Captured = { spec: {}, disposed: 0 }
    const runner = hostSubagentRunner(
      fakeRuntime(
        captured,
        Promise.resolve({
          stopReason: 'completed',
          output: [{ type: 'text', text: 'the verdict' }],
        }),
      ),
      agent,
    )
    const result = await runner.run({
      provider: 'codex-subagent',
      prompt: 'prompt',
      reviewer: 'codex',
      label: 'delegation:task-review',
      delivery: 'parent',
      cwd: '/snapshot',
      model: 'gpt-6-astra',
      reasoningEffort: 'xhigh',
      agentOptions: { maxTokens: 10 },
    })
    expect(result).toMatchObject({ childId: 'child-1', completed: true, text: 'the verdict' })
    expect(captured.spec.label).toBe('delegation:task-review')
    expect(captured.spec.delivery).toBe('parent')
    expect(captured.spec.cwd).toBe('/snapshot')
    expect(captured.spec.agentOptions).toEqual({
      maxTokens: 10,
      model: 'gpt-6-astra',
      reasoningEffort: 'xhigh',
    })
    expect(captured.disposed).toBe(0)
  })

  it('requests JSON for a schema and parses it from the final text on DSH 0.4', async () => {
    const captured: Captured = { spec: {}, disposed: 0 }
    const runner = hostSubagentRunner(
      fakeRuntime(
        captured,
        Promise.resolve({
          stopReason: 'completed',
          output: [{ type: 'text', text: '```json\n{"verdict":"PASS"}\n```' }],
        }),
      ),
      agent,
    )
    const result = await runner.run({
      provider: 'spawn',
      prompt: 'prompt',
      schema: { type: 'object', required: ['verdict'] },
    })
    const prompt = (captured.spec.prompt as Array<{ type: string; text: string }>)[0]?.text
    expect(prompt).toContain('JSON Schema')
    expect(prompt).toContain('"required":["verdict"]')
    expect(captured.spec.outputSchema).toBeUndefined()
    expect(result.result).toEqual({ verdict: 'PASS' })
  })

  it('rejects ambiguous multiple JSON containers for a schema result', async () => {
    const captured: Captured = { spec: {}, disposed: 0 }
    const runner = hostSubagentRunner(
      fakeRuntime(
        captured,
        Promise.resolve({
          stopReason: 'completed',
          output: [
            {
              type: 'text',
              text: 'Example: [{"verdict":"PASS"}]\nFinal result: {"verdict":"FAIL"}',
            },
          ],
        }),
      ),
      agent,
    )
    const result = await runner.run({
      provider: 'spawn',
      prompt: 'prompt',
      schema: { type: 'object', required: ['verdict'] },
    })
    expect(result.result).toBeUndefined()
  })

  it('forwards trusted provider thread metadata when the activation exposes it', async () => {
    const captured: Captured = { spec: {}, disposed: 0 }
    const runner = hostSubagentRunner(
      fakeRuntime(
        captured,
        Promise.resolve({
          stopReason: 'completed',
          output: [{ type: 'text', text: 'the verdict' }],
          threadId: 'thread-1',
          threadReuse: 'resumed',
        } as never),
      ),
      agent,
    )
    const result = await runner.run({ provider: 'codex-subagent', prompt: 'prompt' })
    expect(result.threadId).toBe('thread-1')
    expect(result.threadReuse).toBe('resumed')
  })

  it('drops malformed thread metadata from a runtime that exposes none', async () => {
    const captured: Captured = { spec: {}, disposed: 0 }
    const runner = hostSubagentRunner(
      fakeRuntime(
        captured,
        Promise.resolve({
          stopReason: 'completed',
          output: [{ type: 'text', text: 'the verdict' }],
          threadId: 7,
          threadReuse: 'reused',
        } as never),
      ),
      agent,
    )
    const result = await runner.run({ provider: 'codex-subagent', prompt: 'prompt' })
    expect(result.threadId).toBeUndefined()
    expect(result.threadReuse).toBeUndefined()
  })

  it('omits whitespace-only thread evidence the record validator would reject', async () => {
    const captured: Captured = { spec: {}, disposed: 0 }
    const runner = hostSubagentRunner(
      fakeRuntime(
        captured,
        Promise.resolve({
          stopReason: 'completed',
          output: [{ type: 'text', text: 'the verdict' }],
          threadId: '   ',
          threadReuse: 'created',
        } as never),
      ),
      agent,
    )
    const result = await runner.run({ provider: 'codex-subagent', prompt: 'prompt' })
    expect(result.threadId).toBeUndefined()
    expect(result.threadReuse).toBeUndefined()
  })

  it('preserves a nonblank provider handle verbatim', async () => {
    const captured: Captured = { spec: {}, disposed: 0 }
    const runner = hostSubagentRunner(
      fakeRuntime(
        captured,
        Promise.resolve({
          stopReason: 'completed',
          output: [{ type: 'text', text: 'the verdict' }],
          threadId: ' thread-7 ',
          threadReuse: 'resumed',
        } as never),
      ),
      agent,
    )
    const result = await runner.run({ provider: 'codex-subagent', prompt: 'prompt' })
    expect(result.threadId).toBe(' thread-7 ')
    expect(result.threadReuse).toBe('resumed')
  })

  it('disposes a published activation when the caller times out', async () => {
    const captured: Captured = { spec: {}, disposed: 0 }
    let resolveResult: (value: {
      stopReason: string
      output: Array<{ type: string; text: string }>
    }) => void = () => undefined
    const pending = new Promise<{
      stopReason: string
      output: Array<{ type: string; text: string }>
    }>((resolve) => {
      resolveResult = resolve
    })
    const runner = hostSubagentRunner(fakeRuntime(captured, pending), agent)
    const controller = new AbortController()
    const running = runner.run({ provider: 'codex-subagent', prompt: 'prompt' }, controller.signal)
    await new Promise((resolve) => setTimeout(resolve, 10))
    controller.abort()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(captured.disposed).toBe(1)
    resolveResult({ stopReason: 'cancelled', output: [] })
    const result = await running
    expect(result.completed).toBe(false)
  })

  it('waits for the disposed child before releasing teardown', async () => {
    const captured: Captured = { spec: {}, disposed: 0 }
    const runner = hostSubagentRunner(
      fakeRuntime(
        captured,
        new Promise(() => {
          // A cancelled child never completes; disposal is the only cleanup.
        }),
      ),
      agent,
    )
    const controller = new AbortController()
    void runner.run({ provider: 'codex-subagent', prompt: 'prompt' }, controller.signal)
    await new Promise((resolve) => setTimeout(resolve, 10))
    controller.abort()
    await runner.waitForTeardown?.()
    expect(captured.disposed).toBe(1)
  })
  it('disposes an activation published after the abort already fired', async () => {
    const captured: Captured = { spec: {}, disposed: 0 }
    const runner = hostSubagentRunner(
      fakeRuntime(captured, Promise.resolve({ stopReason: 'completed', output: [] })),
      agent,
    )
    const controller = new AbortController()
    controller.abort()
    await runner.run({ provider: 'codex-subagent', prompt: 'prompt' }, controller.signal)
    expect(captured.disposed).toBe(1)
  })
})

describe('missing provider diagnostic', () => {
  it('names the reviewer, provider, and the config to change', async () => {
    const runtime = { getProvider: () => undefined } as unknown as SubagentRuntime
    const runner = hostSubagentRunner(runtime, agent)
    await expect(
      runner.run({ provider: 'absent', prompt: 'prompt', reviewer: 'codex' }),
    ).rejects.toThrow(/review target "codex" \(provider "absent"\).*reviewers\.codex\.provider/u)
  })
})

describe('adapter start and teardown signals', () => {
  it('reports a start failure through awaitStart and classifies it', async () => {
    const runtime = {
      getProvider: () => ({ name: 'codex-subagent', capabilities: { agentOptions: true } }),
      startActivation: async () => {
        throw new Error('permission denied: reviewer is not authorized')
      },
    } as unknown as SubagentRuntime
    const runner = hostSubagentRunner(runtime, agent)
    const running = runner.run({ provider: 'codex-subagent', prompt: 'prompt', reviewer: 'codex' })
    const startError = await runner.awaitStart?.().catch((error: unknown) => error)
    expect(startError).toBeInstanceOf(Error)
    expect(classifyFailure(startError, 'start')).toMatchObject({
      failureClass: 'permission',
      transient: false,
    })
    await expect(running).rejects.toThrow(/could not start: permission denied/)
  })

  it('resolves awaitStart only after the activation is published', async () => {
    const captured: Captured = { spec: {}, disposed: 0 }
    let publish: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      publish = resolve
    })
    const runtime = {
      getProvider: () => ({ name: 'codex-subagent', capabilities: { agentOptions: true } }),
      startActivation: async (spec: Record<string, unknown>) => {
        captured.spec = spec
        await gate
        return {
          childId: 'child-1',
          name: 'child',
          result: Promise.resolve({ stopReason: 'completed', output: [] }),
          dispose: async () => undefined,
        }
      },
    } as unknown as SubagentRuntime
    const runner = hostSubagentRunner(runtime, agent)
    const running = runner.run({ provider: 'codex-subagent', prompt: 'prompt' })
    let started = false
    void runner.awaitStart?.().then(() => {
      started = true
    })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(started).toBe(false)
    publish?.()
    const activatedAt = await runner.awaitStart?.()
    // The confirmation carries the actual activation time, not just a signal.
    expect(activatedAt).toBeTypeOf('number')
    expect(activatedAt ?? 0).toBeLessThanOrEqual(Date.now())
    expect(started).toBe(true)
    await running
  })

  it('preserves a dispose failure and retries it until teardown confirms', async () => {
    const captured: Captured = { spec: {}, disposed: 0 }
    let failures = 2
    const runtime = {
      getProvider: () => ({ name: 'codex-subagent', capabilities: { agentOptions: true } }),
      startActivation: async () => ({
        childId: 'child-1',
        name: 'child',
        result: new Promise(() => undefined),
        dispose: async () => {
          captured.disposed += 1
          if (failures > 0) {
            failures -= 1
            throw new Error('teardown unconfirmed')
          }
        },
      }),
    } as unknown as SubagentRuntime
    const runner = hostSubagentRunner(runtime, agent)
    const controller = new AbortController()
    void runner.run({ provider: 'codex-subagent', prompt: 'prompt' }, controller.signal)
    await new Promise((resolve) => setTimeout(resolve, 10))
    controller.abort()
    await new Promise((resolve) => setTimeout(resolve, 10))
    await expect(runner.waitForTeardown?.()).rejects.toThrow(/teardown unconfirmed/)
    await expect(runner.waitForTeardown?.()).resolves.toBeUndefined()
    expect(captured.disposed).toBe(3)
    await expect(runner.waitForTeardown?.()).resolves.toBeUndefined()
    expect(captured.disposed).toBe(3)
  })
})

/* ------------------------------------------------------------------ */
/* Durable per-unit review roles                                       */
/* ------------------------------------------------------------------ */

interface RoleRunResult {
  stopReason: string
  output: Array<{ type: string; text: string }>
  diagnostic?: string
}

interface Deferred<T> {
  readonly promise: Promise<T>
  resolve(value: T): void
  reject(error: unknown): void
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined
  let reject: (error: unknown) => void = () => undefined
  const promise = new Promise<T>((settle, fail) => {
    resolve = settle
    reject = fail
  })
  return { promise, resolve, reject }
}

interface RoleRound {
  readonly spec: Record<string, unknown>
  readonly childId: string
  readonly result: Deferred<RoleRunResult>
}

function roleRuntime(
  options: {
    providerDeclaration?: 'legacy' | 'continuable'
    failSend?: string
    failCode?: string
    holdSend?: boolean
    admitSend?: Promise<void>
    writeThread?: boolean
    startMessageId?: string | ((round: number) => string)
    sendMessageId?: string | ((count: number) => string)
    onActivate?: (context: { childId: string; messageId: string }) => void
    onSend?: (context: { childId: string; messageId: string }) => void
  } = {},
) {
  let next = 0
  let disposed = 0
  const rounds: RoleRound[] = []
  const sent: Array<{ target: string; text: string }> = []
  const sendRequests: string[] = []
  const interrupts: string[] = []
  const runtime = {
    getProvider: () =>
      options.providerDeclaration === 'continuable'
        ? { name: 'spawn', capabilities: { agentOptions: true }, continuable: true }
        : {
            name: 'spawn',
            capabilities: { agentOptions: true },
            prepareContinuable: async () => undefined,
          },
    startActivation: async (spec: Record<string, unknown>) => {
      next += 1
      const childId = `child-${String(next)}`
      const result = deferred<RoleRunResult>()
      const cwd = String(spec.cwd)
      if (options.writeThread !== false) {
        await mkdir(join(cwd, '.dsh', 'delegation'), { recursive: true })
        await writeFile(
          join(cwd, '.dsh', 'delegation', 'codex-visible-threads.json'),
          `${JSON.stringify({
            version: 1,
            threads: [
              {
                sessionId: childId,
                threadId: `thread-${String(next)}`,
                cwd,
                sandbox: 'read-only',
                model: null,
                effort: null,
                timestamp: '2026-12-05T00:00:00.000Z',
              },
            ],
          })}\n`,
          'utf8',
        )
      }
      rounds.push({ spec, childId, result })
      const messageId =
        typeof options.startMessageId === 'function'
          ? options.startMessageId(next)
          : (options.startMessageId ?? `message-start-${String(next)}`)
      options.onActivate?.({ childId, messageId })
      return {
        childId,
        name: `agent-${String(next)}`,
        messageId,
        result: result.promise,
        dispose: async () => {
          disposed += 1
        },
      }
    },
    sendMessage: async (
      _sender: unknown,
      target: unknown,
      content: Array<{ type: string; text: string }>,
      sendOptions: { signal: AbortSignal },
    ) => {
      sendRequests.push(String(target))
      if (options.admitSend !== undefined) await options.admitSend
      if (options.failSend !== undefined) {
        const error = new Error(options.failSend) as Error & { code?: string }
        if (options.failCode !== undefined) error.code = options.failCode
        throw error
      }
      sent.push({ target: String(target), text: content.map((block) => block.text).join('\n') })
      if (options.holdSend === true) {
        // A real cold resume can be aborted while it waits for the child lock.
        await new Promise<void>((_resolve, reject) => {
          if (sendOptions.signal.aborted) {
            reject(new Error('aborted before acceptance'))
            return
          }
          sendOptions.signal.addEventListener(
            'abort',
            () => reject(new Error('aborted before acceptance')),
            { once: true },
          )
        })
      }
      const messageId =
        typeof options.sendMessageId === 'function'
          ? options.sendMessageId(sent.length)
          : (options.sendMessageId ?? `message-sent-${String(sent.length)}`)
      options.onSend?.({ childId: String(target), messageId })
      return messageId
    },
    interrupt: (target: unknown) => {
      interrupts.push(String(target))
    },
  }
  return {
    runtime: runtime as unknown as SubagentRuntime,
    rounds,
    sent,
    sendRequests,
    interrupts,
    disposed: () => disposed,
  }
}

function roleAgent(id: string) {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  const value = {
    id,
    session: { id },
    ctx: {
      on: (name: string, listener: (...args: unknown[]) => void) => {
        const set = listeners.get(name) ?? new Set()
        set.add(listener)
        listeners.set(name, set)
        return () => {
          set.delete(listener)
          if (set.size === 0) listeners.delete(name)
        }
      },
    },
  }
  return {
    agent: value as unknown as Agent,
    end: (info: unknown): void => {
      for (const listener of [...(listeners.get('subagent/end') ?? [])]) listener(info)
    },
    emit: (name: string, ...args: unknown[]): void => {
      for (const listener of [...(listeners.get(name) ?? [])]) listener(...args)
    },
    listenerCount: (): number => {
      let count = 0
      for (const set of listeners.values()) count += set.size
      return count
    },
  }
}

async function until(check: () => boolean): Promise<void> {
  for (let index = 0; index < 400; index += 1) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('the test condition was not reached')
}

const roleRoots: string[] = []

afterEach(async () => {
  for (const root of roleRoots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function roleFixture(): Promise<{ workspace: string; cwd: string }> {
  const workspace = await mkdtemp(join(tmpdir(), 'workflows-role-'))
  roleRoots.push(workspace)
  const cwd = join(workspace, '.dsh', 'workflows', 'snapshots', 'review-unit')
  await mkdir(cwd, { recursive: true })
  return { workspace, cwd }
}

function roleRequest(
  fixture: { workspace: string; cwd: string },
  overrides: Record<string, unknown> = {},
) {
  return {
    provider: 'spawn',
    prompt: 'round prompt',
    reviewer: 'codex',
    label: 'delegation:task-review',
    // A profile may resolve caller delivery; a review role child is cataloged.
    delivery: 'caller' as const,
    cwd: fixture.cwd,
    role: { workspace: fixture.workspace, unit: 'review:auth:whole:spec' },
    model: 'gpt-6.2-astra',
    reasoningEffort: 'xhigh',
    agentOptions: { provider: 'codex-cli' },
    ...overrides,
  }
}

async function roleStore(workspace: string): Promise<{ roles: Array<Record<string, unknown>> }> {
  return JSON.parse(
    await readFile(join(workspace, '.dsh', 'workflows', 'review-roles.json'), 'utf8'),
  ) as { roles: Array<Record<string, unknown>> }
}

function visibleThreads(cwd: string): Promise<{ threads: Array<Record<string, unknown>> }> {
  return readFile(join(cwd, '.dsh', 'delegation', 'codex-visible-threads.json'), 'utf8').then(
    (text) => JSON.parse(text) as { threads: Array<Record<string, unknown>> },
  )
}

describe('durable review roles', () => {
  it.each(['legacy', 'continuable'] as const)(
    'continues one unit child and its thread across a rebuilt checkout (%s declaration)',
    async (providerDeclaration) => {
      const fixture = await roleFixture()
      const fake = roleRuntime({ providerDeclaration })
      const identity = roleAgent('session-1')
      const firstRunner = hostSubagentRunner(fake.runtime, identity.agent)
      const first = firstRunner.run(roleRequest(fixture))
      await until(() => fake.rounds.length === 1)
      expect(fake.rounds[0]?.spec.delivery).toBe('parent')
      fake.rounds[0]?.result.resolve({
        stopReason: 'completed',
        output: [{ type: 'text', text: 'verdict one' }],
      })
      expect(await first).toMatchObject({
        childId: 'child-1',
        completed: true,
        text: 'verdict one',
      })
      await firstRunner.waitForTeardown?.()
      expect(fake.disposed()).toBe(1)
      const stored = await roleStore(fixture.workspace)
      expect(stored.roles).toHaveLength(1)
      expect(stored.roles[0]).toMatchObject({
        unit: 'review:auth:whole:spec',
        reviewer: 'codex',
        owner: 'session-1',
        childId: 'child-1',
        thread: { threadId: 'thread-1' },
      })

      // The disposable checkout is removed between rounds and rebuilt.
      await rm(join(fixture.cwd, '.dsh'), { recursive: true, force: true })
      // A fresh runner holds no in-memory state: the store is the only seam.
      const secondRunner = hostSubagentRunner(fake.runtime, identity.agent)
      const second = secondRunner.run(roleRequest(fixture, { prompt: 'round two' }))
      await until(() => fake.sent.length === 1)
      expect(fake.sent[0]).toMatchObject({ target: 'child-1', text: 'round two' })
      expect((await visibleThreads(fixture.cwd)).threads[0]).toMatchObject({
        sessionId: 'child-1',
        threadId: 'thread-1',
      })
      identity.end({
        id: 'child-1',
        stopReason: 'completed',
        lastAssistantMessage: [{ type: 'text', text: 'verdict two' }],
      })
      // The cached mapping drove the restore, but a native continuation cannot
      // prove the turn's thread: the result carries no confirmed thread fields.
      expect(await second).toEqual({
        childId: 'child-1',
        completed: true,
        text: 'verdict two',
      })
      expect(fake.rounds).toHaveLength(1)
    },
  )

  it('recognizes both local provider declarations and rejects an external provider', () => {
    expect(isContinuableProvider({ prepareContinuable: async () => undefined })).toBe(true)
    expect(isContinuableProvider({ continuable: true })).toBe(true)
    expect(isContinuableProvider({ name: 'external', start: async () => undefined })).toBe(false)
  })

  it('does not overwrite a shared thread map it cannot read', async () => {
    const fixture = await roleFixture()
    const mapPath = join(fixture.cwd, '.dsh', 'delegation', 'codex-visible-threads.json')
    // A directory makes the map read fail with a non-ENOENT error.
    await mkdir(mapPath, { recursive: true })
    await expect(
      restoreReviewRoleThread(fixture.cwd, {
        sessionId: 'child-1',
        threadId: 'thread-1',
        cwd: fixture.cwd,
        sandbox: 'read-only',
        model: null,
        effort: null,
        timestamp: '2026-12-05T00:00:00.000Z',
      }),
    ).resolves.toBeUndefined()
    expect((await stat(mapPath)).isDirectory()).toBe(true)
  })

  it('starts a fresh child when the reviewer configuration changes', async () => {
    const fixture = await roleFixture()
    const fake = roleRuntime()
    const identity = roleAgent('session-1')
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const first = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v1' }],
    })
    await first
    await runner.waitForTeardown?.()
    const second = runner.run(roleRequest(fixture, { model: 'other-model' }))
    await until(() => fake.rounds.length === 2)
    expect(fake.sent).toHaveLength(0)
    expect(fake.rounds[1]?.childId).toBe('child-2')
    fake.rounds[1]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v2' }],
    })
    await second
    await runner.waitForTeardown?.()
    const stored = await roleStore(fixture.workspace)
    expect(stored.roles).toHaveLength(1)
    expect(stored.roles[0]).toMatchObject({ childId: 'child-2' })
  })

  it('starts fresh for a different unit and runs both units in parallel', async () => {
    const first = await roleFixture()
    const second = await roleFixture()
    const fake = roleRuntime()
    const identity = roleAgent('session-1')
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const unitA = runner.run(
      roleRequest(first, { role: { workspace: first.workspace, unit: 'review:auth:task:one' } }),
    )
    const unitB = runner.run(
      roleRequest(second, { role: { workspace: first.workspace, unit: 'review:auth:task:two' } }),
    )
    await until(() => fake.rounds.length === 2)
    // Two units start concurrently; key each round by its own checkout rather
    // than by the order the fake recorded them.
    const roundA = fake.rounds.find((round) => round.spec.cwd === first.cwd)
    const roundB = fake.rounds.find((round) => round.spec.cwd === second.cwd)
    if (roundA === undefined || roundB === undefined) throw new Error('test rounds missing')
    roundA.result.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'a1' }] })
    roundB.result.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'b1' }] })
    expect(await unitA).toMatchObject({ childId: roundA.childId, text: 'a1' })
    expect(await unitB).toMatchObject({ childId: roundB.childId, text: 'b1' })
    await runner.waitForTeardown?.()

    // The later round of each unit continues its own child, in parallel.
    const againA = runner.run(
      roleRequest(first, {
        prompt: 'a2',
        role: { workspace: first.workspace, unit: 'review:auth:task:one' },
      }),
    )
    const againB = runner.run(
      roleRequest(second, {
        prompt: 'b2',
        role: { workspace: first.workspace, unit: 'review:auth:task:two' },
      }),
    )
    await until(() => fake.sent.length === 2)
    expect(fake.sent.map((entry) => entry.target).sort()).toEqual(
      [roundA.childId, roundB.childId].sort(),
    )
    identity.end({
      id: roundA.childId,
      stopReason: 'completed',
      lastAssistantMessage: [{ type: 'text', text: 'a2' }],
    })
    identity.end({
      id: roundB.childId,
      stopReason: 'completed',
      lastAssistantMessage: [{ type: 'text', text: 'b2' }],
    })
    expect(await againA).toMatchObject({ childId: roundA.childId, text: 'a2' })
    expect(await againB).toMatchObject({ childId: roundB.childId, text: 'b2' })
  })

  it('never continues another root session’s child', async () => {
    const fixture = await roleFixture()
    const fake = roleRuntime()
    const first = hostSubagentRunner(fake.runtime, roleAgent('session-1').agent)
    const started = first.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v1' }],
    })
    await started
    await first.waitForTeardown?.()
    const other = hostSubagentRunner(fake.runtime, roleAgent('session-2').agent)
    const second = other.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 2)
    expect(fake.sent).toHaveLength(0)
    expect(fake.rounds[1]?.childId).toBe('child-2')
    fake.rounds[1]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v2' }],
    })
    await second
    await other.waitForTeardown?.()
    // Both roots keep their own durable entry for the same unit.
    const roles = (await roleStore(fixture.workspace)).roles
    expect(roles).toHaveLength(2)
    expect(roles.map((role) => `${String(role.owner)}:${String(role.childId)}`).sort()).toEqual([
      'session-1:child-1',
      'session-2:child-2',
    ])
  })

  it('starts fresh when the role store entry is missing', async () => {
    const fixture = await roleFixture()
    const fake = roleRuntime()
    const identity = roleAgent('session-1')
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const started = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v1' }],
    })
    await started
    await runner.waitForTeardown?.()
    await rm(join(fixture.workspace, '.dsh', 'workflows', 'review-roles.json'), { force: true })
    const second = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 2)
    expect(fake.rounds[1]?.childId).toBe('child-2')
    fake.rounds[1]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v2' }],
    })
    await second
    await runner.waitForTeardown?.()
    const roles = (await roleStore(fixture.workspace)).roles
    expect(roles).toHaveLength(1)
    expect(roles[0]).toMatchObject({ childId: 'child-2' })
  })

  it('starts fresh when the role store entry is corrupt', async () => {
    const fixture = await roleFixture()
    const fake = roleRuntime()
    const identity = roleAgent('session-1')
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const started = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v1' }],
    })
    await started
    await runner.waitForTeardown?.()
    await writeFile(
      join(fixture.workspace, '.dsh', 'workflows', 'review-roles.json'),
      '{not json',
      'utf8',
    )
    const second = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 2)
    expect(fake.sent).toHaveLength(0)
    expect(fake.rounds[1]?.childId).toBe('child-2')
    fake.rounds[1]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v2' }],
    })
    await second
    await runner.waitForTeardown?.()
    expect((await roleStore(fixture.workspace)).roles[0]).toMatchObject({ childId: 'child-2' })
  })

  it('starts fresh when the review checkout path changes', async () => {
    const fixture = await roleFixture()
    const fake = roleRuntime()
    const identity = roleAgent('session-1')
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const started = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v1' }],
    })
    await started
    await runner.waitForTeardown?.()
    const moved = join(fixture.workspace, '.dsh', 'workflows', 'snapshots', 'review-unit-2')
    await mkdir(moved, { recursive: true })
    const second = runner.run(roleRequest({ ...fixture, cwd: moved }))
    await until(() => fake.rounds.length === 2)
    expect(fake.sent).toHaveLength(0)
    expect(fake.rounds[1]?.childId).toBe('child-2')
    fake.rounds[1]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v2' }],
    })
    await second
    await runner.waitForTeardown?.()
    expect((await roleStore(fixture.workspace)).roles[0]).toMatchObject({ childId: 'child-2' })
  })

  it('starts a fresh child when the stored child cannot be continued', async () => {
    const fixture = await roleFixture()
    const fake = roleRuntime({
      failSend: 'subagent "child-1" has no supported continuation state',
      failCode: 'NOT_RESUMABLE',
    })
    const identity = roleAgent('session-1')
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const first = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v1' }],
    })
    await first
    await runner.waitForTeardown?.()
    const second = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 2)
    // The unusable child accepted no prompt; the fresh child took the round.
    expect(fake.sent).toHaveLength(0)
    expect(fake.rounds[1]?.childId).toBe('child-2')
    fake.rounds[1]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v2' }],
    })
    expect(await second).toMatchObject({ childId: 'child-2', text: 'v2' })
    await runner.waitForTeardown?.()
    // The unusable entry is replaced by the child that actually ran.
    expect((await roleStore(fixture.workspace)).roles[0]).toMatchObject({ childId: 'child-2' })
  })

  it('fails the round and keeps the stored child on a capacity rejection', async () => {
    const fixture = await roleFixture()
    const fake = roleRuntime({
      failSend: 'subagent "child-1" is at capacity',
      failCode: 'ACTIVATION_LIMIT_REACHED',
    })
    const identity = roleAgent('session-1')
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const first = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v1' }],
    })
    await first
    await runner.waitForTeardown?.()
    const second = runner.run(roleRequest(fixture))
    await expect(second).rejects.toThrow(/at capacity/u)
    await expect(runner.awaitStart?.()).rejects.toThrow(/at capacity/u)
    // Capacity is not "unusable": no fresh row, no replaced entry.
    expect(fake.rounds).toHaveLength(1)
    expect((await roleStore(fixture.workspace)).roles[0]).toMatchObject({ childId: 'child-1' })
  })

  it('ignores a stale settlement that arrives before the prompt is accepted', async () => {
    const fixture = await roleFixture()
    const admit = deferred<void>()
    const fake = roleRuntime({ admitSend: admit.promise })
    const identity = roleAgent('session-1')
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const first = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v1' }],
    })
    await first
    await runner.waitForTeardown?.()
    const second = runner.run(roleRequest(fixture, { prompt: 'round two' }))
    await until(() => fake.sendRequests.length === 1)
    // A closing manual follow-up settles before the review prompt is admitted.
    identity.end({
      id: 'child-1',
      stopReason: 'completed',
      lastAssistantMessage: [{ type: 'text', text: 'stale follow-up' }],
    })
    admit.resolve()
    await until(() => fake.sent.length === 1)
    identity.end({
      id: 'child-1',
      stopReason: 'completed',
      lastAssistantMessage: [{ type: 'text', text: 'round two verdict' }],
    })
    expect(await second).toMatchObject({
      childId: 'child-1',
      completed: true,
      text: 'round two verdict',
    })
  })

  it('starts a fresh child when the stored codex-cli role has no thread entry', async () => {
    const fixture = await roleFixture()
    const fake = roleRuntime({ writeThread: false })
    const identity = roleAgent('session-1')
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const first = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v1' }],
    })
    await first
    await runner.waitForTeardown?.()
    expect((await roleStore(fixture.workspace)).roles[0]).not.toHaveProperty('thread')
    const second = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 2)
    expect(fake.sent).toHaveLength(0)
    expect(fake.rounds[1]?.childId).toBe('child-2')
    fake.rounds[1]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v2' }],
    })
    await second
    await runner.waitForTeardown?.()
    expect((await roleStore(fixture.workspace)).roles[0]).toMatchObject({ childId: 'child-2' })
  })

  it('starts fresh when the stored thread names another child', async () => {
    const fixture = await roleFixture()
    const fake = roleRuntime()
    const identity = roleAgent('session-1')
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const started = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v1' }],
    })
    await started
    await runner.waitForTeardown?.()
    const storePath = join(fixture.workspace, '.dsh', 'workflows', 'review-roles.json')
    const raw = JSON.parse(await readFile(storePath, 'utf8')) as {
      roles: Array<{ thread: { sessionId: string } }>
    }
    const role = raw.roles[0]
    if (role === undefined) throw new Error('test role missing')
    role.thread.sessionId = 'another-child'
    await writeFile(storePath, JSON.stringify(raw), 'utf8')
    const second = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 2)
    expect(fake.sent).toHaveLength(0)
    expect(fake.rounds[1]?.childId).toBe('child-2')
    fake.rounds[1]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v2' }],
    })
    await second
    await runner.waitForTeardown?.()
  })

  it('starts fresh when the stored child is absent from its creator catalog', async () => {
    const fixture = await roleFixture()
    const fake = roleRuntime({
      failSend: 'subagent is absent from its creator catalog',
      failCode: 'UNAUTHORIZED',
    })
    const identity = roleAgent('session-1')
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const first = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v1' }],
    })
    await first
    await runner.waitForTeardown?.()
    const second = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 2)
    expect(fake.rounds[1]?.childId).toBe('child-2')
    fake.rounds[1]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v2' }],
    })
    expect(await second).toMatchObject({ childId: 'child-2', text: 'v2' })
    await runner.waitForTeardown?.()
  })

  it('never reports a resumed thread for a failed continuation round', async () => {
    const fixture = await roleFixture()
    const fake = roleRuntime()
    const identity = roleAgent('session-1')
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const first = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v1' }],
    })
    await first
    await runner.waitForTeardown?.()
    const second = runner.run(roleRequest(fixture))
    await until(() => fake.sent.length === 1)
    // The child fails before Codex reports a thread; the restored entry is not
    // proof that a resume happened.
    identity.end({ id: 'child-1', stopReason: 'error' })
    expect(await second).toEqual({ childId: 'child-1', completed: false })
  })

  it('settles a delegate-continued round on the owning root context', async () => {
    const fixture = await roleFixture()
    const fake = roleRuntime()
    const root = roleAgent('root-1')
    ;(fake.runtime as unknown as { rootOf?: () => unknown }).rootOf = () => root.agent
    const delegate = roleAgent('delegate-1')
    const runner = hostSubagentRunner(fake.runtime, delegate.agent)
    const first = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    // The role child is created under the owning root, so its settlement
    // notice reaches the root even after the starting delegate is gone.
    expect(fake.rounds[0]?.spec.parent).toBe(root.agent)
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v1' }],
    })
    await first
    await runner.waitForTeardown?.()
    // The unit is keyed to the root, so a delegate's later round reuses it.
    expect((await roleStore(fixture.workspace)).roles[0]).toMatchObject({ owner: 'root-1' })
    const second = runner.run(roleRequest(fixture, { prompt: 'round two' }))
    await until(() => fake.sent.length === 1)
    root.end({
      id: 'child-1',
      stopReason: 'completed',
      lastAssistantMessage: [{ type: 'text', text: 'round two verdict' }],
    })
    expect(await second).toMatchObject({ childId: 'child-1', text: 'round two verdict' })
  })

  it('does not replace the role store when it cannot be read', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'workflows-role-store-'))
    roleRoots.push(workspace)
    const storePath = join(workspace, '.dsh', 'workflows', 'review-roles.json')
    // A directory makes the read fail with a non-ENOENT error.
    await mkdir(storePath, { recursive: true })
    const entry: ReviewRoleEntry = {
      unit: 'review:unit',
      reviewer: 'codex',
      owner: 'session-1',
      provider: 'spawn',
      fingerprint: 'f',
      childId: 'child-1',
      name: 'agent-1',
      cwd: workspace,
      updatedAt: '2026-12-05T00:00:00.000Z',
    }
    await expect(writeReviewRole(workspace, entry)).resolves.toBeUndefined()
    expect((await stat(storePath)).isDirectory()).toBe(true)
  })

  it('releases teardown when an abort lands before the prompt is accepted', async () => {
    const fixture = await roleFixture()
    const fake = roleRuntime({ holdSend: true })
    const identity = roleAgent('session-1')
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const first = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v1' }],
    })
    await first
    await runner.waitForTeardown?.()
    const controller = new AbortController()
    const second = runner.run(roleRequest(fixture), controller.signal)
    await until(() => fake.sent.length === 1)
    // Teardown may start before admission settles; a rejected admission must
    // release it instead of waiting for a settlement that cannot arrive.
    const teardown = runner.waitForTeardown?.() ?? Promise.resolve()
    controller.abort()
    await expect(second).rejects.toThrow(/aborted before acceptance/u)
    await expect(teardown).resolves.toBeUndefined()
  })

  it('interrupts the continued child on abort and holds teardown for its settlement', async () => {
    const fixture = await roleFixture()
    const fake = roleRuntime()
    const identity = roleAgent('session-1')
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const first = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v1' }],
    })
    await first
    await runner.waitForTeardown?.()
    const controller = new AbortController()
    const second = runner.run(roleRequest(fixture), controller.signal)
    await until(() => fake.sent.length === 1)
    controller.abort()
    expect(fake.interrupts).toEqual(['child-1'])
    const teardown = runner.waitForTeardown?.() ?? Promise.resolve()
    identity.end({
      id: 'child-1',
      stopReason: 'aborted',
      lastAssistantMessage: [{ type: 'text', text: 'partial' }],
    })
    await teardown
    expect(await second).toMatchObject({ childId: 'child-1', completed: false })
  })

  it.each(['continuation', 'fresh'] as const)(
    'does not dispatch a %s role start when stopped during the delayed role read',
    async (kind) => {
      const fixture = await roleFixture()
      const fake = roleRuntime()
      const identity = roleAgent('session-1')
      if (kind === 'continuation') {
        const firstRunner = hostSubagentRunner(fake.runtime, identity.agent)
        const first = firstRunner.run(roleRequest(fixture))
        await until(() => fake.rounds.length === 1)
        fake.rounds[0]?.result.resolve({
          stopReason: 'completed',
          output: [{ type: 'text', text: 'v1' }],
        })
        await first
        await firstRunner.waitForTeardown?.()
      }
      let releaseRead!: () => void
      const readGate = new Promise<void>((resolve) => {
        releaseRead = resolve
      })
      let readEntered!: () => void
      const entered = new Promise<void>((resolve) => {
        readEntered = resolve
      })
      roleReadHook.gate = readGate
      roleReadHook.onRead = () => readEntered()
      try {
        const runner = hostSubagentRunner(fake.runtime, identity.agent)
        const controller = new AbortController()
        const pending = runner.run(roleRequest(fixture, { prompt: 'round two' }), controller.signal)
        await entered
        controller.abort()
        releaseRead()
        await expect(pending).rejects.toThrow(/stopped before the reviewer was dispatched/u)
        await expect(runner.awaitStart?.()).rejects.toThrow(
          /stopped before the reviewer was dispatched/u,
        )
        expect(fake.sent).toHaveLength(0)
        expect(fake.rounds).toHaveLength(kind === 'continuation' ? 1 : 0)
      } finally {
        roleReadHook.gate = undefined
        roleReadHook.onRead = undefined
      }
    },
  )

  it.each(['continuation', 'fresh'] as const)(
    'does not dispatch a %s role start when cancelled flips during the delayed role read without an aborted signal',
    async (kind) => {
      const fixture = await roleFixture()
      const fake = roleRuntime()
      const identity = roleAgent('session-1')
      if (kind === 'continuation') {
        const firstRunner = hostSubagentRunner(fake.runtime, identity.agent)
        const first = firstRunner.run(roleRequest(fixture))
        await until(() => fake.rounds.length === 1)
        fake.rounds[0]?.result.resolve({
          stopReason: 'completed',
          output: [{ type: 'text', text: 'v1' }],
        })
        await first
        await firstRunner.waitForTeardown?.()
      }
      let releaseRead!: () => void
      const readGate = new Promise<void>((resolve) => {
        releaseRead = resolve
      })
      let readEntered!: () => void
      const entered = new Promise<void>((resolve) => {
        readEntered = resolve
      })
      roleReadHook.gate = readGate
      roleReadHook.onRead = () => readEntered()
      let cancelled = false
      try {
        const runner = hostSubagentRunner(fake.runtime, identity.agent)
        const pending = runner.run(
          roleRequest(fixture, { prompt: 'round two', cancelled: () => cancelled }),
        )
        await entered
        cancelled = true
        releaseRead()
        await expect(pending).rejects.toThrow(/stopped before the reviewer was dispatched/u)
        await expect(runner.awaitStart?.()).rejects.toThrow(
          /stopped before the reviewer was dispatched/u,
        )
        expect(fake.sent).toHaveLength(0)
        expect(fake.rounds).toHaveLength(kind === 'continuation' ? 1 : 0)
      } finally {
        roleReadHook.gate = undefined
        roleReadHook.onRead = undefined
      }
    },
  )

  it('projects a matching committed CYBER_POLICY ending for a new local child without a result diagnostic', async () => {
    const fixture = await roleFixture()
    const identity = roleAgent('session-1')
    const fake = roleRuntime({
      startMessageId: 'message-activation',
      onActivate: ({ childId, messageId }) => {
        identity.emit('subagent/start', { id: childId, runId: 'run-1' })
        identity.emit('agent/inbox/claimed', {
          agent: { id: childId },
          message: { id: messageId },
          turn: 3,
        })
        identity.emit(
          'session/event',
          { id: childId },
          {
            type: 'turn/end',
            data: {
              turn: 3,
              reason: { kind: 'error', error: { code: 'CYBER_POLICY', status: 403 } },
            },
          },
        )
      },
    })
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const pending = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'error',
      output: [{ type: 'text', text: 'partial answer that resembles a verdict' }],
    })
    const result = await pending
    expect(result).toMatchObject({
      childId: 'child-1',
      completed: false,
      text: 'partial answer that resembles a verdict',
      error: 'Subagent failure (code: CYBER_POLICY; HTTP status: 403)',
    })
    expect(identity.listenerCount()).toBe(0)
  })

  it('prefers a matching structured refusal over a trusted result diagnostic and keeps code-only diagnostics', async () => {
    const fixture = await roleFixture()
    const identity = roleAgent('session-1')
    const fake = roleRuntime({
      startMessageId: 'message-activation',
      onActivate: ({ childId, messageId }) => {
        identity.emit('subagent/start', { id: childId, runId: 'run-1' })
        identity.emit('agent/inbox/claimed', {
          agent: { id: childId },
          message: { id: messageId },
          turn: 1,
        })
        identity.emit(
          'session/event',
          { id: childId },
          {
            type: 'turn/end',
            data: { turn: 1, reason: { kind: 'error', error: { code: 'CYBER_POLICY' } } },
          },
        )
      },
    })
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const pending = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'error',
      output: [],
      diagnostic: 'Subagent failure (code: UNKNOWN)',
    })
    expect((await pending).error).toBe('Subagent failure (code: CYBER_POLICY)')
    expect(identity.listenerCount()).toBe(0)
  })

  it('continues the same child with a matching committed refusal before sendMessage resolves', async () => {
    const fixture = await roleFixture()
    const identity = roleAgent('session-1')
    let refused = true
    const fake = roleRuntime({
      sendMessageId: 'message-continued',
      onSend: ({ childId, messageId }) => {
        if (!refused) return
        identity.emit(
          'session/event',
          { id: 'child-other' },
          {
            type: 'turn/end',
            data: { turn: 9, reason: { kind: 'error', error: { code: 'CYBER_POLICY' } } },
          },
        )
        identity.emit('subagent/start', { id: childId, runId: 'run-2' })
        identity.emit('agent/inbox/claimed', {
          agent: { id: childId },
          message: { id: 'stale-follow-up' },
          turn: 8,
        })
        identity.emit('agent/inbox/claimed', {
          agent: { id: childId },
          message: { id: messageId },
          turn: 9,
        })
        identity.emit(
          'session/event',
          { id: childId },
          {
            type: 'turn/end',
            data: {
              turn: 9,
              reason: { kind: 'error', error: { code: 'CYBER_POLICY', status: 429 } },
            },
          },
        )
      },
    })
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const first = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v1' }],
    })
    await first
    await runner.waitForTeardown?.()
    const second = runner.run(roleRequest(fixture, { prompt: 'round two' }))
    await until(() => fake.sent.length === 1)
    identity.end({
      id: 'child-1',
      stopReason: 'error',
      lastAssistantMessage: [{ type: 'text', text: 'partial' }],
    })
    expect(await second).toMatchObject({
      childId: 'child-1',
      completed: false,
      error: 'Subagent failure (code: CYBER_POLICY; HTTP status: 429)',
    })
    expect(identity.listenerCount()).toBe(0)

    refused = false
    const third = runner.run(roleRequest(fixture, { prompt: 'round three' }))
    await until(() => fake.sent.length === 2)
    identity.end({
      id: 'child-1',
      stopReason: 'completed',
      lastAssistantMessage: [{ type: 'text', text: 'v3' }],
    })
    expect(await third).toEqual({ childId: 'child-1', completed: true, text: 'v3' })
    expect(identity.listenerCount()).toBe(0)
  })

  it('ignores unrelated children and mismatched messages and keeps a trusted result diagnostic fallback', async () => {
    const fixture = await roleFixture()
    const identity = roleAgent('session-1')
    const fake = roleRuntime({
      startMessageId: 'message-activation',
      onActivate: ({ childId }) => {
        identity.emit('subagent/start', { id: childId, runId: 'run-1' })
        identity.emit('agent/inbox/claimed', {
          agent: { id: childId },
          message: { id: 'other-message' },
          turn: 1,
        })
        identity.emit(
          'session/event',
          { id: childId },
          {
            type: 'turn/end',
            data: { turn: 1, reason: { kind: 'error', error: { code: 'CYBER_POLICY' } } },
          },
        )
      },
    })
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const pending = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'error',
      output: [],
      diagnostic: 'Subagent failure (code: UNKNOWN)',
    })
    expect((await pending).error).toBe('Subagent failure (code: UNKNOWN)')
    expect(identity.listenerCount()).toBe(0)
  })

  it('keeps a new local child refusal after 256 unrelated-session claims', async () => {
    const fixture = await roleFixture()
    const identity = roleAgent('session-1')
    let emitted = false
    const fake = roleRuntime({
      startMessageId: 'message-activation',
      onActivate: ({ childId, messageId }) => {
        setTimeout(() => {
          identity.emit('subagent/start', { id: childId, runId: 'run-1' })
          identity.emit('agent/inbox/claimed', {
            agent: { id: childId },
            message: { id: messageId },
            turn: 3,
          })
          for (let index = 0; index < 256; index += 1) {
            identity.emit('agent/inbox/claimed', {
              agent: { id: `other-${String(index)}` },
              message: { id: `foreign-${String(index)}` },
              turn: index,
            })
          }
          identity.emit(
            'session/event',
            { id: childId },
            {
              type: 'turn/end',
              data: {
                turn: 3,
                reason: { kind: 'error', error: { code: 'CYBER_POLICY', status: 403 } },
              },
            },
          )
          emitted = true
        }, 0)
      },
    })
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const pending = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1 && emitted)
    fake.rounds[0]?.result.resolve({
      stopReason: 'error',
      output: [{ type: 'text', text: 'partial answer that resembles a verdict' }],
    })
    expect(await pending).toMatchObject({
      childId: 'child-1',
      completed: false,
      error: 'Subagent failure (code: CYBER_POLICY; HTTP status: 403)',
    })
    expect(identity.listenerCount()).toBe(0)
  })

  it('keeps a continued child refusal after 256 unrelated-session claims', async () => {
    const fixture = await roleFixture()
    const identity = roleAgent('session-1')
    let emitted = false
    const fake = roleRuntime({
      sendMessageId: 'message-continued',
      onSend: ({ childId, messageId }) => {
        setTimeout(() => {
          identity.emit('subagent/start', { id: childId, runId: 'run-2' })
          identity.emit('agent/inbox/claimed', {
            agent: { id: childId },
            message: { id: messageId },
            turn: 7,
          })
          for (let index = 0; index < 256; index += 1) {
            identity.emit('agent/inbox/claimed', {
              agent: { id: `other-${String(index)}` },
              message: { id: `foreign-${String(index)}` },
              turn: index,
            })
          }
          identity.emit(
            'session/event',
            { id: childId },
            {
              type: 'turn/end',
              data: {
                turn: 7,
                reason: { kind: 'error', error: { code: 'CYBER_POLICY', status: 403 } },
              },
            },
          )
          identity.end({
            id: childId,
            runId: 'run-2',
            stopReason: 'error',
            lastAssistantMessage: [{ type: 'text', text: 'partial' }],
          })
          emitted = true
        }, 0)
      },
    })
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const first = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v1' }],
    })
    await first
    await runner.waitForTeardown?.()
    const second = runner.run(roleRequest(fixture, { prompt: 'round two' }))
    await until(() => fake.sent.length === 1 && emitted)
    expect(await second).toMatchObject({
      childId: 'child-1',
      completed: false,
      error: 'Subagent failure (code: CYBER_POLICY; HTTP status: 403)',
    })
    await expect(runner.waitForTeardown?.()).resolves.toBeUndefined()
    expect(identity.listenerCount()).toBe(0)
  })

  it('settles a continued round whose matching subagent/end precedes admission', async () => {
    const fixture = await roleFixture()
    const identity = roleAgent('session-1')
    const fake = roleRuntime({
      sendMessageId: 'message-early-end',
      onSend: ({ childId, messageId }) => {
        identity.end({
          id: childId,
          runId: 'run-old',
          stopReason: 'completed',
          lastAssistantMessage: [{ type: 'text', text: 'stale older request' }],
        })
        identity.emit('subagent/start', { id: childId, runId: 'run-2' })
        identity.emit('agent/inbox/claimed', {
          agent: { id: childId },
          message: { id: messageId },
          turn: 5,
        })
        identity.emit(
          'session/event',
          { id: childId },
          {
            type: 'turn/end',
            data: {
              turn: 5,
              reason: { kind: 'error', error: { code: 'CYBER_POLICY', status: 403 } },
            },
          },
        )
        identity.end({
          id: childId,
          runId: 'run-2',
          stopReason: 'error',
          lastAssistantMessage: [{ type: 'text', text: 'partial' }],
        })
      },
    })
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const first = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v1' }],
    })
    await first
    await runner.waitForTeardown?.()
    const second = runner.run(roleRequest(fixture, { prompt: 'round two' }))
    expect(await second).toEqual({
      childId: 'child-1',
      completed: false,
      text: 'partial',
      error: 'Subagent failure (code: CYBER_POLICY; HTTP status: 403)',
    })
    await expect(runner.waitForTeardown?.()).resolves.toBeUndefined()
    expect(identity.listenerCount()).toBe(0)
  })
})

describe('bounded assessment launch enforcement', () => {
  it('enforces read-only, no-review-authority, no-delegation and effective output bounds at start', async () => {
    const captured: Captured = { spec: {}, disposed: 0 }
    const startedChildren: string[] = []
    const runtime = {
      getProvider: () => ({ name: 'spawn', capabilities: { agentOptions: true } }),
      startActivation: async (spec: Record<string, unknown>) => {
        captured.spec = spec
        return {
          childId: 'assess-child-9',
          name: 'assessment',
          result: Promise.resolve({
            stopReason: 'completed',
            output: [{ type: 'text', text: '{}' }],
          }),
          dispose: async () => {
            captured.disposed += 1
          },
        }
      },
    } as unknown as SubagentRuntime
    const runner = hostSubagentRunner(runtime, agent)
    const result = await runner.run({
      provider: 'spawn',
      prompt: 'bounded assessment',
      label: 'workflows session review review-1',
      delivery: 'caller',
      model: 'deepseek-flash',
      agentOptions: { provider: 'spawn', model: 'deepseek-flash', maxTokens: 8192 },
      readOnly: true,
      reviewAuthority: false,
      delegation: 'none',
      bounds: { maxOutputTokens: 4096 },
      onChildStarted: (childId: string) => {
        startedChildren.push(childId)
      },
    } as never)
    expect(result).toMatchObject({ childId: 'assess-child-9', completed: true, text: '{}' })
    expect(captured.spec).toMatchObject({
      provider: 'spawn',
      delivery: 'caller',
      readOnly: true,
      reviewAuthority: false,
      delegation: 'none',
      maxDepth: 0,
      toolFilter: { allow: [] },
    })
    expect(captured.spec.agentOptions).toMatchObject({
      provider: 'spawn',
      model: 'deepseek-flash',
      maxTokens: 4096,
    })
    expect(startedChildren).toEqual(['assess-child-9'])
    expect(captured.spec).not.toHaveProperty('reviewer')
    expect(captured.spec).not.toHaveProperty('role')
  })

  it('caps the effective output token limit to the assessment bound even when no agentOptions limit is requested', async () => {
    const captured: Captured = { spec: {}, disposed: 0 }
    const runner = hostSubagentRunner(
      fakeRuntime(
        captured,
        Promise.resolve({
          stopReason: 'completed',
          output: [{ type: 'text', text: '{}' }],
        }),
      ),
      agent,
    )
    await runner.run({
      provider: 'codex-subagent',
      prompt: 'bounded assessment',
      delivery: 'caller',
      readOnly: true,
      reviewAuthority: false,
      delegation: 'none',
      bounds: { maxOutputTokens: 2048 },
    } as never)
    expect(captured.spec.agentOptions).toMatchObject({ maxTokens: 2048 })
  })

  it('refuses prompt-only or incomplete assessment restrictions and provider capability gaps without starting', async () => {
    const captured: Captured = { spec: {}, disposed: 0 }
    const runner = hostSubagentRunner(
      fakeRuntime(
        captured,
        Promise.resolve({
          stopReason: 'completed',
          output: [{ type: 'text', text: '{}' }],
        }),
      ),
      agent,
    )
    const base = {
      provider: 'codex-subagent',
      prompt: 'You are read-only and must not delegate or claim review authority.',
      delivery: 'caller',
    }
    for (const request of [
      { ...base, readOnly: true, reviewAuthority: false, delegation: 'none' },
      { ...base, bounds: { maxOutputTokens: 4096 }, delegation: 'none' },
      {
        ...base,
        readOnly: true,
        reviewAuthority: true,
        delegation: 'none',
        bounds: { maxOutputTokens: 4096 },
      },
      {
        ...base,
        readOnly: true,
        reviewAuthority: false,
        delegation: 'allowed',
        bounds: { maxOutputTokens: 4096 },
      },
      {
        ...base,
        readOnly: true,
        reviewAuthority: false,
        delegation: 'none',
        bounds: { maxOutputTokens: 0 },
      },
    ]) {
      await expect(runner.run(request as never)).rejects.toThrow(
        /bounded assessment launch refused/u,
      )
    }
    expect(captured.spec).toEqual({})

    let weakStarts = 0
    const weakRuntime = {
      getProvider: () => ({ name: 'spawn', capabilities: { agentOptions: false } }),
      startActivation: async () => {
        weakStarts += 1
        throw new Error('must not start')
      },
    } as unknown as SubagentRuntime
    await expect(
      hostSubagentRunner(weakRuntime, agent).run({
        ...base,
        provider: 'spawn',
        readOnly: true,
        reviewAuthority: false,
        delegation: 'none',
        bounds: { maxOutputTokens: 4096 },
      } as never),
    ).rejects.toThrow(/bounded assessment launch refused/u)
    expect(weakStarts).toBe(0)

    let opaqueStarts = 0
    const opaqueRuntime = {
      startActivation: async () => {
        opaqueStarts += 1
        throw new Error('must not start')
      },
    } as unknown as SubagentRuntime
    await expect(
      hostSubagentRunner(opaqueRuntime, agent).run({
        ...base,
        provider: 'spawn',
        readOnly: true,
        reviewAuthority: false,
        delegation: 'none',
        bounds: { maxOutputTokens: 4096 },
      } as never),
    ).rejects.toThrow(/bounded assessment launch refused/u)
    expect(opaqueStarts).toBe(0)
  })
})
