import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  derivePolicyPin,
  installAutomationPolicy,
  scheduleMessageTaskIds,
} from '../../src/host/automation-policy.js'
import { SessionSpawnAuthority } from '../../src/host/grant-authority.js'
import { SessionToolsHost } from '../../src/host/session-tools.js'
import { type OwnerAutomationPolicyRequest, ROOT_SESSION_OPERATIONS } from '../../src/host/types.js'

const dirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'session-tools-auto-'))
  dirs.push(dir)
  return dir
}

function tempState(): string {
  return join(tempDir(), 'policies.json')
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

type Message = {
  readonly id: string
  readonly source: { readonly kind: string }
  readonly content: readonly { readonly type: 'text'; readonly text: string }[]
}

function message(id: string, taskIds: readonly string[], batch = false): Message {
  const text = batch
    ? [
        '[SCHEDULE REMINDER BATCH]',
        `reminders_json: ${JSON.stringify(taskIds.map((taskId) => ({ schedule_id: taskId })))}`,
        'occurrence_at: 1970-01-01T00:00:01.100Z',
      ].join('\n')
    : [
        '[SCHEDULE REMINDER]',
        `schedule_id_json: ${JSON.stringify(taskIds[0])}`,
        'occurrence_at: 1970-01-01T00:00:01.100Z',
      ].join('\n')
  return { id, source: { kind: 'schedule' }, content: [{ type: 'text', text }] }
}

function policy(
  taskId: string,
  pin: OwnerAutomationPolicyRequest['targetPin'],
): OwnerAutomationPolicyRequest {
  return {
    taskId,
    targetPin: pin,
    operations: [...ROOT_SESSION_OPERATIONS],
    allowedNodeIds: ['local'],
    allowedWorkspaceIds: ['ws1'],
    maxActiveChildren: 2,
    maxTotalSpawns: 3,
    maxSpawnsPerMinute: 2,
    remainingDepth: 0,
    expiresAt: 1_000_000,
    grantTtlMs: 60_000,
  }
}

interface TaskState {
  id: string
  target: Record<string, unknown>
  lastDelivery?: Record<string, unknown>
  history: Record<string, unknown>[]
}

function makeHarness(
  options: {
    statePath?: string
    receiptTimeoutMs?: number
    noSchedule?: boolean
    lockedDelete?: boolean
  } = {},
) {
  let now = 1_000
  const authority = new SessionSpawnAuthority({
    ...(options.statePath === undefined ? {} : { statePath: options.statePath }),
    now: () => now,
  })
  const sessions = new Map<
    string,
    { header: { id: string; createdAt: number; cwd: string }; events: unknown[] }
  >()
  const workspaceBySession = new Map<string, string>()
  const workspaces = [{ id: 'ws1', title: 'Work', path: '/work' }]
  const tasks = new Map<string, TaskState>()
  const listeners = new Map<string, Set<(...args: never[]) => unknown>>()
  const emit = (event: string): void => {
    for (const listener of listeners.get(event) ?? []) {
      void (listener as (...args: unknown[]) => unknown)()
    }
  }
  const schedule = {
    view: vi.fn(async (request: { readonly id: string }) => {
      const task = tasks.get(request.id)
      if (task === undefined) return { id: request.id, code: 'schedule_not_found' }
      return {
        id: task.id,
        target: task.target,
        ...(task.lastDelivery === undefined ? {} : { lastDelivery: task.lastDelivery }),
      }
    }),
    history: vi.fn(async (request: { readonly id: string; readonly limit: number }) => {
      const task = tasks.get(request.id)
      if (task === undefined) return { id: request.id, code: 'schedule_not_found' }
      return { id: task.id, records: [...task.history].reverse().slice(0, request.limit) }
    }),
    edit: vi.fn(async (request: unknown) => {
      if (typeof request !== 'object' || request === null) return undefined
      const record = request as Record<string, unknown>
      const id = String(record.id)
      const task = tasks.get(id)
      if (task === undefined) return { id, code: 'schedule_not_found' }
      if (record.action === 'delete') {
        tasks.delete(id)
      } else if (record.action === 'update') {
        const patch = record.patch as Record<string, unknown> | undefined
        if (patch?.target !== undefined)
          task.target = structuredClone(patch.target) as Record<string, unknown>
      }
      emit('schedule/changed')
      return { id, action: record.action }
    }),
  }
  const originalEdit = schedule.edit
  if (options.lockedDelete === true) {
    Object.defineProperty(schedule, 'delete', {
      value: vi.fn(async () => ({ deleted: true })),
      writable: false,
      configurable: false,
    })
  }
  const ctx = {
    on: (event: string, listener: (...args: never[]) => unknown) => {
      const set = listeners.get(event) ?? new Set()
      set.add(listener)
      listeners.set(event, set)
      return () => set.delete(listener)
    },
  }
  const liveHost = new SessionToolsHost({
    authority,
    controller: { list: async () => ({ items: [] }) },
    workspaceRegistry: {
      list: () => workspaces,
      resolveBySession: (sessionId: string) => {
        const id = workspaceBySession.get(sessionId)
        return id === undefined ? undefined : workspaces.find((workspace) => workspace.id === id)
      },
    },
    sessions: () => ({ get: (sessionId: string) => sessions.get(sessionId) }) as never,
    sessionQuery: {
      readSession: async (sessionId: string) => {
        const session = sessions.get(sessionId)
        if (session === undefined) throw new Error('missing')
        return { session: session.header, events: session.events }
      },
    } as never,
  })
  const runtime = installAutomationPolicy(ctx as never, {
    authority,
    host: liveHost,
    getSchedule: () => (options.noSchedule === true ? undefined : (schedule as never)),
    receiptTimeoutMs: options.receiptTimeoutMs ?? 200,
    warn: () => undefined,
  })
  return {
    authority,
    host: liveHost,
    schedule,
    originalEdit,
    tasks,
    sessions,
    workspaceBySession,
    runtime,
    advance: (ms: number) => {
      now += ms
    },
    setNow: (value: number) => {
      now = value
    },
    pauseGuard: () => runtime.dispose(),
    task: (id: string, target: Record<string, unknown>) => {
      const task: TaskState = { id, target, history: [] }
      tasks.set(id, task)
      return task
    },
    session: (id: string, createdAt: number, workspaceId = 'ws1', agentPreset?: string) => {
      sessions.set(id, {
        header: {
          id,
          createdAt,
          cwd: '/work',
          ...(agentPreset === undefined ? {} : { agentPreset }),
        },
        events: [],
      })
      workspaceBySession.set(id, workspaceId)
    },
    deliver: (taskId: string, sessionId: string, messageId: string, deliveredAt: string) => {
      const task = tasks.get(taskId)
      if (task === undefined) throw new Error('missing task')
      const receipt = { messageId, targetSessionId: sessionId, deliveredAt }
      task.lastDelivery = receipt
      task.history.push(receipt)
    },
    emit,
    approveCurrent: (taskId: string) => {
      runtime.guardInstalled
      return authority.approvePolicy(taskId)
    },
  }
}

describe('schedule message parser and policy pin', () => {
  it('parses only authentic Schedule sources and supports both pinned framings', () => {
    expect(scheduleMessageTaskIds(message('m1', ['t1']))).toEqual(['t1'])
    expect(scheduleMessageTaskIds(message('m2', ['t1', 't2'], true))).toEqual(['t1', 't2'])
    expect(
      scheduleMessageTaskIds({
        id: 'forged',
        source: { kind: 'user' },
        content: message('m3', ['t1']).content,
      }),
    ).toEqual([])
    expect(
      scheduleMessageTaskIds({ id: 'bad', source: { kind: 'schedule' }, content: [] }),
    ).toEqual([])
  })

  it('derives pins only for new/new_once workspace targets without cwd', () => {
    expect(
      derivePolicyPin({
        target: { kind: 'new', create: { workspaceId: 'ws1', agentPreset: 'std' } },
      }),
    ).toEqual({ kind: 'new', workspaceId: 'ws1', agentPreset: 'std' })
    expect(
      derivePolicyPin({
        target: { kind: 'new_once', sessionId: 'session-a', create: { workspaceId: 'ws1' } },
      }),
    ).toEqual({ kind: 'new_once', workspaceId: 'ws1', sessionId: 'session-a' })
    expect(
      derivePolicyPin({ target: { kind: 'new', create: { workspaceId: 'ws1', cwd: '/work' } } }),
    ).toBeUndefined()
    expect(derivePolicyPin({ target: { kind: 'session', sessionId: 's' } })).toBeUndefined()
  })
})

describe('Automation policy guard and pre-step binding', () => {
  it('suspends a policy durably before a guarded retarget and refuses the edit if suspension fails', async () => {
    const h = makeHarness({ statePath: tempState() })
    h.session('session-a', 1_500)
    h.task('task-1', { kind: 'new', create: { workspaceId: 'ws1' } })
    const saved = h.authority.setPolicy(policy('task-1', { kind: 'new', workspaceId: 'ws1' }))
    expect(saved.suspended).toBe(false)
    await h.schedule.edit({
      id: 'task-1',
      action: 'update',
      patch: { target: { kind: 'session', sessionId: 'session-a' } },
    })
    expect(h.authority.getPolicy('task-1')?.suspended).toBe(true)
    const snapshot = h.authority.getPolicy('task-1')
    const spy = vi.spyOn(h.authority, 'suspendPolicy').mockImplementation(() => {
      throw new Error('disk full')
    })
    await expect(
      h.schedule.edit({
        id: 'task-1',
        action: 'update',
        patch: { target: { kind: 'new', create: { workspaceId: 'ws1' } } },
      }),
    ).rejects.toThrow('disk full')
    spy.mockRestore()
    expect(h.tasks.get('task-1')?.target.kind).toBe('session')
    expect(snapshot?.suspended).toBe(true)
    h.authority.approvePolicy('task-1')
    h.pauseGuard()
    expect(h.authority.getPolicy('task-1')?.suspended).toBe(true)
  })

  it('fails closed when guard installation or durable suspension persistence is unavailable', async () => {
    const withoutSchedule = makeHarness({ noSchedule: true })
    expect(withoutSchedule.runtime.guardInstalled).toBe(false)
    expect(() =>
      withoutSchedule.authority.setPolicy(policy('task-1', { kind: 'new', workspaceId: 'ws1' })),
    ).toThrowError(expect.objectContaining({ code: 'schedule-guard-unavailable' }))

    const blockedParent = join(tempDir(), 'blocked')
    writeFileSync(blockedParent, 'not a directory', 'utf8')
    const blocked = makeHarness({ statePath: join(blockedParent, 'policies.json') })
    blocked.session('session-a', 1_500)
    blocked.task('task-1', { kind: 'new', create: { workspaceId: 'ws1' } })
    expect(() =>
      blocked.authority.setPolicy(policy('task-1', { kind: 'new', workspaceId: 'ws1' })),
    ).toThrowError(expect.objectContaining({ code: 'policy-state-persist-failed' }))
    expect(blocked.authority.getPolicy('task-1')).toBeUndefined()

    const statePath = tempState()
    const suspended = makeHarness({ statePath })
    suspended.session('session-a', 1_500)
    suspended.task('task-1', { kind: 'new', create: { workspaceId: 'ws1' } })
    suspended.authority.setPolicy(policy('task-1', { kind: 'new', workspaceId: 'ws1' }))
    rmSync(statePath, { force: true })
    mkdirSync(statePath)
    await expect(
      suspended.schedule.edit({
        id: 'task-1',
        action: 'update',
        patch: { target: { kind: 'session', sessionId: 'session-a' } },
      }),
    ).rejects.toMatchObject({ code: 'policy-state-persist-failed' })
    expect(suspended.tasks.get('task-1')?.target.kind).toBe('new')
    expect(suspended.authority.getPolicy('task-1')?.suspended).toBe(true)
  })

  it('fails closed on partial guard installation and detects lost guard coverage', async () => {
    const partial = makeHarness({ lockedDelete: true })
    expect(partial.runtime.guardInstalled).toBe(false)
    expect(partial.schedule.edit).toBe(partial.originalEdit)
    expect(() =>
      partial.authority.setPolicy(policy('task-1', { kind: 'new', workspaceId: 'ws1' })),
    ).toThrowError(expect.objectContaining({ code: 'schedule-guard-unavailable' }))

    const h = makeHarness({ statePath: tempState() })
    h.session('session-a', 1_500)
    h.task('task-1', { kind: 'new', create: { workspaceId: 'ws1' } })
    h.authority.setPolicy(policy('task-1', { kind: 'new', workspaceId: 'ws1' }))
    const scheduleMessage = message('msg-1', ['task-1'])
    h.deliver('task-1', 'session-a', 'msg-1', '1970-01-01T00:00:01.100Z')
    await h.runtime.onPreStep(
      { agent: { id: 'session-a' }, messages: [scheduleMessage] },
      async () => ({ kind: 'enter', messages: [scheduleMessage] }),
    )
    expect(h.authority.getGrant('session-a')).toMatchObject({ source: 'automation' })
    const wrappedEdit = h.schedule.edit
    const replacement = vi.fn(async () => ({ id: 'task-1', action: 'update' }))
    ;(h.schedule as unknown as Record<string, unknown>).edit = replacement
    expect(h.runtime.guardInstalled).toBe(false)
    expect(h.authority.isGuardActive()).toBe(false)
    expect(h.authority.getPolicy('task-1')?.suspended).toBe(true)
    expect(h.authority.getGrant('session-a')).toMatchObject({ revoked: true })
    expect(() =>
      h.authority.authorizeSessionOperation('session-a', 'prompt', 'target'),
    ).toThrowError(expect.objectContaining({ code: 'grant-revoked' }))
    expect(() => h.authority.approvePolicy('task-1')).toThrowError(
      expect.objectContaining({ code: 'schedule-guard-unavailable' }),
    )
    expect(() =>
      h.authority.setPolicy(policy('task-1', { kind: 'new', workspaceId: 'ws1' })),
    ).toThrowError(expect.objectContaining({ code: 'schedule-guard-unavailable' }))
    ;(h.schedule as unknown as Record<string, unknown>).edit = wrappedEdit
    expect(h.runtime.guardInstalled).toBe(false)
  })

  it('detects transient wrapper replacement even when the wrapper is restored before checking', async () => {
    const h = makeHarness({ statePath: tempState() })
    h.session('session-a', 1_500)
    h.task('task-1', { kind: 'new', create: { workspaceId: 'ws1' } })
    h.authority.setPolicy(policy('task-1', { kind: 'new', workspaceId: 'ws1' }))
    const scheduleMessage = message('msg-1', ['task-1'])
    h.deliver('task-1', 'session-a', 'msg-1', '1970-01-01T00:00:01.100Z')
    await h.runtime.onPreStep(
      { agent: { id: 'session-a' }, messages: [scheduleMessage] },
      async () => ({ kind: 'enter', messages: [scheduleMessage] }),
    )
    expect(h.authority.getGrant('session-a')).toMatchObject({ source: 'automation' })
    const wrappedEdit = h.schedule.edit
    expect(Object.getOwnPropertySymbols(h.schedule)).toEqual([])
    expect(Object.getOwnPropertyDescriptor(h.schedule, 'edit')?.configurable).toBe(false)
    expect(() =>
      Object.defineProperty(h.schedule, 'edit', {
        value: h.originalEdit,
        configurable: true,
        writable: true,
      }),
    ).toThrow(TypeError)
    ;(h.schedule as unknown as Record<string, unknown>).edit = vi.fn(async () => undefined)
    ;(h.schedule as unknown as Record<string, unknown>).edit = wrappedEdit
    expect(h.runtime.guardInstalled).toBe(false)
    expect(h.authority.getPolicy('task-1')?.suspended).toBe(true)
    expect(h.authority.getGrant('session-a')).toMatchObject({ revoked: true })
    expect(() => h.authority.approvePolicy('task-1')).toThrowError(
      expect.objectContaining({ code: 'schedule-guard-unavailable' }),
    )
  })

  it('keeps decisions and messages unchanged and refuses missing, mismatched, older, or cancelled receipts', async () => {
    const h = makeHarness({ receiptTimeoutMs: 40 })
    h.session('s1', 1_200)
    h.task('task-1', { kind: 'new', create: { workspaceId: 'ws1' } })
    h.authority.setPolicy(policy('task-1', { kind: 'new', workspaceId: 'ws1' }))
    const ordinary = {
      id: 'ordinary-1',
      source: { kind: 'user' },
      content: [{ type: 'text' as const, text: 'ordinary input' }],
    }
    const scheduleMessage = message('msg-1', ['task-1'])
    const decision = {
      kind: 'enter' as const,
      messages: [ordinary, scheduleMessage],
    }
    h.deliver('task-1', 'another-session', 'msg-1', '1970-01-01T00:00:01.100Z')
    const returned = await h.runtime.onPreStep(
      { agent: { id: 's1' }, messages: [scheduleMessage] },
      async () => decision,
    )
    expect(returned).toBe(decision)
    expect((returned as { messages?: unknown }).messages).toEqual([ordinary, scheduleMessage])
    expect(h.authority.getGrant('s1')).toBeUndefined()

    h.deliver('task-1', 's1', 'msg-1', '1969-12-31T23:59:59.000Z')
    await h.runtime.onPreStep(
      { agent: { id: 's1' }, messages: [scheduleMessage] },
      async () => decision,
    )
    expect(h.authority.getGrant('s1')).toBeUndefined()

    const slow = makeHarness({ receiptTimeoutMs: 5_000 })
    slow.session('s2', 1_200)
    slow.task('task-2', { kind: 'new', create: { workspaceId: 'ws1' } })
    slow.authority.setPolicy(policy('task-2', { kind: 'new', workspaceId: 'ws1' }))
    const controller = new AbortController()
    const cancelled = slow.runtime.onPreStep(
      {
        agent: { id: 's2' },
        messages: [message('msg-2', ['task-2'])],
        signal: controller.signal,
      },
      async () => ({
        kind: 'enter',
        messages: [message('msg-2', ['task-2'])],
      }),
    )
    setTimeout(() => controller.abort(), 10)
    const started = Date.now()
    await cancelled
    expect(Date.now() - started).toBeLessThan(500)
    expect(slow.authority.getGrant('s2')).toBeUndefined()
  })

  it('rechecks preset and approval after async reads, bounds reads by deadline, and stops on cancel', async () => {
    const preset = makeHarness({ receiptTimeoutMs: 50 })
    preset.session('preset-session', 1_200, 'ws1', 'other')
    preset.task('task-p', { kind: 'new', create: { workspaceId: 'ws1', agentPreset: 'standard' } })
    preset.authority.setPolicy(
      policy('task-p', { kind: 'new', workspaceId: 'ws1', agentPreset: 'standard' }),
    )
    preset.deliver('task-p', 'preset-session', 'msg-p', '1970-01-01T00:00:01.100Z')
    await preset.runtime.onPreStep(
      { agent: { id: 'preset-session' }, messages: [message('msg-p', ['task-p'])] },
      async () => ({ kind: 'enter', messages: [message('msg-p', ['task-p'])] }),
    )
    expect(preset.authority.getGrant('preset-session')).toBeUndefined()

    const reapproved = makeHarness({ receiptTimeoutMs: 500 })
    reapproved.session('s-reapprove', 1_500)
    reapproved.task('task-r', { kind: 'new', create: { workspaceId: 'ws1' } })
    reapproved.authority.setPolicy(policy('task-r', { kind: 'new', workspaceId: 'ws1' }))
    reapproved.deliver('task-r', 's-reapprove', 'msg-r', '1970-01-01T00:00:01.100Z')
    const originalBinding = reapproved.host.sessionBinding.bind(reapproved.host)
    let releaseBinding: () => void = () => undefined
    const bindingGate = new Promise<void>((resolve) => {
      releaseBinding = resolve
    })
    let bindingEntered: () => void = () => undefined
    const started = new Promise<void>((resolve) => {
      bindingEntered = resolve
    })
    const spy = vi.spyOn(reapproved.host, 'sessionBinding').mockImplementationOnce(async (id) => {
      bindingEntered()
      await bindingGate
      return await originalBinding(id)
    })
    const pending = reapproved.runtime.onPreStep(
      { agent: { id: 's-reapprove' }, messages: [message('msg-r', ['task-r'])] },
      async () => ({ kind: 'enter', messages: [message('msg-r', ['task-r'])] }),
    )
    await started
    reapproved.setNow(2_000)
    reapproved.authority.approvePolicy('task-r')
    releaseBinding()
    await pending
    expect(reapproved.authority.getGrant('s-reapprove')).toBeUndefined()
    spy.mockRestore()

    const cancelled = makeHarness({ receiptTimeoutMs: 5_000 })
    cancelled.session('s-cancel', 1_500)
    cancelled.task('task-c', { kind: 'new', create: { workspaceId: 'ws1' } })
    cancelled.authority.setPolicy(policy('task-c', { kind: 'new', workspaceId: 'ws1' }))
    cancelled.deliver('task-c', 's-cancel', 'msg-c', '1970-01-01T00:00:01.100Z')
    let cancelEntered: () => void = () => undefined
    const cancelStarted = new Promise<void>((resolve) => {
      cancelEntered = resolve
    })
    vi.spyOn(cancelled.host, 'sessionBinding').mockImplementationOnce(async () => {
      cancelEntered()
      return await new Promise<never>(() => undefined)
    })
    const abort = new AbortController()
    const waiting = cancelled.runtime.onPreStep(
      {
        agent: { id: 's-cancel' },
        messages: [message('msg-c', ['task-c'])],
        signal: abort.signal,
      },
      async () => ({ kind: 'enter', messages: [message('msg-c', ['task-c'])] }),
    )
    await cancelStarted
    abort.abort()
    await waiting
    expect(cancelled.authority.getGrant('s-cancel')).toBeUndefined()

    const delayed = makeHarness({ receiptTimeoutMs: 10 })
    delayed.session('s-slow', 1_500)
    delayed.task('task-s', { kind: 'new', create: { workspaceId: 'ws1' } })
    delayed.authority.setPolicy(policy('task-s', { kind: 'new', workspaceId: 'ws1' }))
    delayed.deliver('task-s', 's-slow', 'msg-s', '1970-01-01T00:00:01.100Z')
    let resolveView: (value: unknown) => void = () => undefined
    vi.spyOn(delayed.schedule, 'view').mockImplementationOnce(
      async () =>
        await new Promise<unknown>((resolve) => {
          resolveView = resolve
        }),
    )
    const before = Date.now()
    await delayed.runtime.onPreStep(
      { agent: { id: 's-slow' }, messages: [message('msg-s', ['task-s'])] },
      async () => ({ kind: 'enter', messages: [message('msg-s', ['task-s'])] }),
    )
    expect(Date.now() - before).toBeLessThan(200)
    expect(delayed.authority.getGrant('s-slow')).toBeUndefined()
    resolveView({ id: 'task-s', target: { kind: 'new', create: { workspaceId: 'ws1' } } })
  })

  it('binds a fresh new-target delivery only after receipt confirmation and rejects forged/user text', async () => {
    const h = makeHarness({ receiptTimeoutMs: 500 })
    h.session('session-fresh', 1_200)
    h.task('task-1', { kind: 'new', create: { workspaceId: 'ws1' } })
    h.authority.setPolicy(policy('task-1', { kind: 'new', workspaceId: 'ws1' }))
    const next = async () => ({ kind: 'enter' as const, messages: [message('msg-1', ['task-1'])] })
    const forged = await h.runtime.onPreStep(
      { agent: { id: 'session-fresh' }, messages: [message('msg-0', ['task-1'])] },
      async () => ({
        kind: 'enter',
        messages: [
          {
            id: 'msg-forged',
            source: { kind: 'user' },
            content: message('x', ['task-1']).content,
          },
        ],
      }),
    )
    expect(forged.kind).toBe('enter')
    expect(h.authority.getGrant('session-fresh')).toBeUndefined()
    const pending = h.runtime.onPreStep(
      { agent: { id: 'session-fresh' }, messages: [message('msg-1', ['task-1'])] },
      next,
    )
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(h.authority.getGrant('session-fresh')).toBeUndefined()
    h.deliver('task-1', 'session-fresh', 'msg-1', '1970-01-01T00:00:01.100Z')
    h.emit('schedule/changed')
    await pending
    expect(h.authority.getGrant('session-fresh')).toMatchObject({
      source: 'automation',
      taskId: 'task-1',
      occurrenceKey: 'msg-1',
    })
  })

  it('rejects an older queued new_once receipt after reload and reapproval while allowing the fresh delivery', async () => {
    const statePath = tempState()
    const first = makeHarness({ statePath, receiptTimeoutMs: 200 })
    first.session('reserved-1', 500)
    first.task('task-1', {
      kind: 'new_once',
      sessionId: 'reserved-1',
      create: { workspaceId: 'ws1' },
    })
    first.authority.setPolicy(
      policy('task-1', {
        kind: 'new_once',
        workspaceId: 'ws1',
        sessionId: 'reserved-1',
      }),
    )
    first.deliver('task-1', 'reserved-1', 'old-msg', '1970-01-01T00:00:01.100Z')
    first.runtime.dispose()

    const second = makeHarness({ statePath, receiptTimeoutMs: 200 })
    second.session('reserved-1', 500)
    second.task('task-1', {
      kind: 'session',
      sessionId: 'reserved-1',
    })
    expect(second.authority.getPolicy('task-1')).toMatchObject({ suspended: true })
    second.setNow(2_000)
    second.authority.setGuardActive(true)
    second.authority.approvePolicy('task-1')
    second.deliver('task-1', 'reserved-1', 'old-msg', '1970-01-01T00:00:01.100Z')
    second.runtime.onPreStep &&
      (await second.runtime.onPreStep(
        { agent: { id: 'reserved-1' }, messages: [message('old-msg', ['task-1'])] },
        async () => ({ kind: 'enter', messages: [message('old-msg', ['task-1'])] }),
      ))
    expect(second.authority.getGrant('reserved-1')).toBeUndefined()

    second.setNow(2_100)
    second.deliver('task-1', 'reserved-1', 'fresh-msg', '1970-01-01T00:00:02.100Z')
    await second.runtime.onPreStep(
      { agent: { id: 'reserved-1' }, messages: [message('fresh-msg', ['task-1'])] },
      async () => ({ kind: 'enter', messages: [message('fresh-msg', ['task-1'])] }),
    )
    expect(second.authority.getGrant('reserved-1')).toMatchObject({
      source: 'automation',
      occurrenceKey: 'fresh-msg',
    })
  })

  it('closes hidden retarget-then-restore with suspension and rejects old queued delivery after owner reapproval', async () => {
    const h = makeHarness({ receiptTimeoutMs: 200 })
    h.session('attacker', 1_500)
    h.session('fresh', 3_050)
    h.task('task-1', { kind: 'new', create: { workspaceId: 'ws1' } })
    h.authority.setPolicy(policy('task-1', { kind: 'new', workspaceId: 'ws1' }))
    await h.schedule.edit({
      id: 'task-1',
      action: 'update',
      patch: { target: { kind: 'session', sessionId: 'attacker' } },
    })
    h.deliver('task-1', 'attacker', 'old-msg', '1970-01-01T00:00:01.600Z')
    await h.schedule.edit({
      id: 'task-1',
      action: 'update',
      patch: { target: { kind: 'new', create: { workspaceId: 'ws1' } } },
    })
    await h.runtime.onPreStep(
      { agent: { id: 'attacker' }, messages: [message('old-msg', ['task-1'])] },
      async () => ({ kind: 'enter', messages: [message('old-msg', ['task-1'])] }),
    )
    expect(h.authority.getGrant('attacker')).toBeUndefined()
    expect(h.authority.getPolicy('task-1')?.suspended).toBe(true)
    h.setNow(3_000)
    h.authority.approvePolicy('task-1')
    await h.runtime.onPreStep(
      { agent: { id: 'attacker' }, messages: [message('old-msg', ['task-1'])] },
      async () => ({ kind: 'enter', messages: [message('old-msg', ['task-1'])] }),
    )
    expect(h.authority.getGrant('attacker')).toBeUndefined()
    h.setNow(3_100)
    h.deliver('task-1', 'fresh', 'fresh-msg', '1970-01-01T00:00:03.100Z')
    await h.runtime.onPreStep(
      { agent: { id: 'fresh' }, messages: [message('fresh-msg', ['task-1'])] },
      async () => ({ kind: 'enter', messages: [message('fresh-msg', ['task-1'])] }),
    )
    expect(h.authority.getGrant('fresh')).toMatchObject({
      source: 'automation',
      occurrenceKey: 'fresh-msg',
    })
  })

  it('times out and unloads without granting, and shares one deadline across a batch', async () => {
    const h = makeHarness({ receiptTimeoutMs: 40 })
    h.session('s1', 1_200)
    h.task('t1', { kind: 'new', create: { workspaceId: 'ws1' } })
    h.task('t2', { kind: 'new', create: { workspaceId: 'ws1' } })
    h.authority.setPolicy(policy('t1', { kind: 'new', workspaceId: 'ws1' }))
    h.authority.setPolicy(policy('t2', { kind: 'new', workspaceId: 'ws1' }))
    h.deliver('t1', 's1', 'batch-1', '1970-01-01T00:00:01.200Z')
    const batch = message('batch-1', ['t1', 't2'], true)
    const started = Date.now()
    await h.runtime.onPreStep({ agent: { id: 's1' }, messages: [batch] }, async () => ({
      kind: 'enter',
      messages: [batch],
    }))
    expect(Date.now() - started).toBeLessThan(250)
    expect(h.authority.getGrant('s1')).toMatchObject({ taskId: 't1' })
    expect(h.authority.getGrant('s1')?.taskId).not.toBe('t2')

    const unloading = makeHarness({ receiptTimeoutMs: 5_000 })
    unloading.session('u1', 1_200)
    unloading.task('task-u', { kind: 'new', create: { workspaceId: 'ws1' } })
    unloading.authority.setPolicy(policy('task-u', { kind: 'new', workspaceId: 'ws1' }))
    const waiting = unloading.runtime.onPreStep(
      { agent: { id: 'u1' }, messages: [message('m-u', ['task-u'])] },
      async () => ({ kind: 'enter', messages: [message('m-u', ['task-u'])] }),
    )
    await new Promise((resolve) => setTimeout(resolve, 10))
    unloading.runtime.dispose()
    await waiting
    expect(unloading.authority.getGrant('u1')).toBeUndefined()
  })

  it('invalidates a confirmed batch candidate when the owner reapproves after another candidate waits', async () => {
    const h = makeHarness({ receiptTimeoutMs: 50 })
    h.session('s1', 1_500)
    h.task('t-a', { kind: 'new', create: { workspaceId: 'ws1' } })
    h.task('t-b', { kind: 'new', create: { workspaceId: 'ws1' } })
    h.authority.setPolicy(policy('t-a', { kind: 'new', workspaceId: 'ws1' }))
    h.authority.setPolicy(policy('t-b', { kind: 'new', workspaceId: 'ws1' }))
    h.deliver('t-a', 's1', 'batch-1', '1970-01-01T00:00:01.100Z')
    const originalView = h.schedule.view.getMockImplementation()
    if (originalView === undefined) throw new Error('missing view implementation')
    let releaseView: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      releaseView = resolve
    })
    let enteredView: () => void = () => undefined
    const viewEntered = new Promise<void>((resolve) => {
      enteredView = resolve
    })
    h.schedule.view.mockImplementation(async (request: { readonly id: string }) => {
      if (request.id === 't-b') {
        enteredView()
        await gate
      }
      return await originalView(request)
    })
    const originalBinding = h.host.sessionBinding.bind(h.host)
    const bindingSpy = vi
      .spyOn(h.host, 'sessionBinding')
      .mockImplementation(async (sessionId) => await originalBinding(sessionId))
    const batch = message('batch-1', ['t-a', 't-b'], true)
    const pending = h.runtime.onPreStep({ agent: { id: 's1' }, messages: [batch] }, async () => ({
      kind: 'enter',
      messages: [batch],
    }))
    await viewEntered
    while (bindingSpy.mock.calls.length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 1))
    }
    h.setNow(2_000)
    h.authority.approvePolicy('t-a')
    releaseView()
    await pending
    expect(h.authority.getGrant('s1')).toBeUndefined()
  })
})
