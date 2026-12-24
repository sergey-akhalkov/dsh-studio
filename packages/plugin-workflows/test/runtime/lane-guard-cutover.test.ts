import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  rmdir,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { apply as applyHost } from '../../src/host/index.ts'

const KEY = 'a'.repeat(64)
const tempDirectories: string[] = []
const disposers: Array<() => void> = []

afterEach(async () => {
  delete process.env.DSH_WORKFLOWS_HOST_KEY
  for (const dispose of disposers.splice(0).reverse()) dispose()
  for (const directory of tempDirectories.splice(0)) {
    await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }).catch(
      () => undefined,
    )
  }
})

type Listener = (...args: unknown[]) => unknown

function fakeHost(workspace: string): {
  ctx: Record<string, unknown>
  agent: Record<string, unknown>
  emit(name: string, ...args: unknown[]): Promise<unknown>
} {
  const listeners = new Map<string, Listener[]>()
  const steers: unknown[] = []
  const agent = {
    id: 'session-1',
    status: 'idle',
    session: { id: 'session-1', header: { origin: 'root' as const, cwd: workspace } },
    ctx: { on: () => () => {} },
    steer: (message: unknown) => steers.push(message),
    inject: () => {},
    inbox: { remove: () => true },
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
      if (name === 'tools') return { get: () => undefined, register: () => () => {} }
      return undefined
    },
    provide: () => {},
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
  const emit = async (name: string, ...args: unknown[]): Promise<unknown> => {
    if (name === 'tools/pre-execute' || name === 'tools/execute') {
      const [payload, finalNext] = args
      let next: () => unknown = finalNext as () => unknown
      for (const listener of [...(listeners.get(name) ?? [])].reverse()) {
        const following = next
        next = () => listener(payload, following)
      }
      return await next()
    }
    let result: unknown
    for (const listener of listeners.get(name) ?? []) result = await listener(...args)
    return result
  }
  return { ctx, agent, emit }
}

async function worktreeFixture(): Promise<{ repo: string; sibling: string }> {
  const parent = await mkdtemp(join(tmpdir(), 'workflows-lane-cutover-'))
  tempDirectories.push(parent)
  const repo = join(parent, 'LaneTests', 'repo')
  await mkdir(repo, { recursive: true })
  await writeFile(join(repo, '.gitignore'), '.dsh/\n', 'utf8')
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: repo, stdio: 'ignore' })
  }
  git('init')
  git('config', 'core.autocrlf', 'false')
  git('config', 'user.name', 'lane-cutover-test')
  git('config', 'user.email', 'lane-cutover@example.test')
  await mkdir(join(repo, 'openspec', 'changes', 'demo'), { recursive: true })
  await writeFile(
    join(repo, 'openspec', 'changes', 'demo', 'tasks.md'),
    '# Tasks\n\n## 1. Write the file `src/a.ts`\n\n- [ ] 1.1 Do it\n',
    'utf8',
  )
  git('add', '-A')
  git('commit', '-m', 'init')
  git('worktree', 'add', '../wt-lane-cutover', '-b', 'wt-lane-cutover')
  return { repo, sibling: join(parent, 'LaneTests', 'wt-lane-cutover') }
}

async function waitForContinuation(
  host: ReturnType<typeof fakeHost>,
  payload: Record<string, unknown>,
): Promise<unknown> {
  const deadline = Date.now() + 10_000
  let last: unknown
  while (Date.now() < deadline) {
    last = await host.emit('tools/pre-execute', payload, async () => ({ kind: 'continue' }))
    if ((last as { kind?: string } | undefined)?.kind === 'continue') return last
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  return last
}

async function waitUntil(check: () => boolean | Promise<boolean>, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('condition did not settle in time')
}

async function removeDirectoryLink(path: string): Promise<void> {
  try {
    await unlink(path)
    return
  } catch {
    // A Windows junction is removed by rmdir rather than unlink.
  }
  try {
    await rmdir(path)
    return
  } catch {
    await rm(path, { force: true })
  }
}

async function warmDefinitions(host: ReturnType<typeof fakeHost>): Promise<void> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const probe = await host.emit(
      'tools/pre-execute',
      {
        agent: host.agent,
        callId: `warmup-${String(attempt)}`,
        name: 'read',
        arguments: {},
      },
      async () => ({ kind: 'continue' }),
    )
    if ((probe as { kind?: string } | undefined)?.kind === 'continue') return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

describe('worker-tag lane guard cutover', () => {
  it('keeps a prepared write lane and its reservation across an own PENDING refusal and a new callId retry', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const { repo } = await worktreeFixture()
    const host = fakeHost(repo)
    applyHost(host.ctx as never, {})
    await warmDefinitions(host)
    const args = {
      description: 'lane-tag: demo#1. Take the write lane.',
      cwd: '../wt-lane-cutover',
    }
    const firstPayload = {
      agent: host.agent,
      callId: 'call-lane-original',
      name: 'subagent',
      arguments: args,
    }
    const first = await host.emit('tools/pre-execute', firstPayload, async () => ({
      kind: 'continue',
    }))
    expect(first).toMatchObject({ kind: 'deny' })
    expect((first as { reason?: string }).reason).toContain('workflows state is being prepared')
    await host.emit('tools/result', firstPayload, {
      isError: true,
      error: { message: (first as { reason?: string }).reason },
      content: [{ type: 'text', text: (first as { reason?: string }).reason ?? '' }],
    })
    let allowed: unknown
    let allowedCallId = ''
    let nextCalls = 0
    const next = async (): Promise<{ readonly kind: 'continue' }> => {
      nextCalls += 1
      return { kind: 'continue' }
    }
    const deadline = Date.now() + 30_000
    // The deadline alone bounds the wait: lane preparation is asynchronous
    // Git/file work, so an attempt cap cuts the window short under load.
    for (let attempt = 0; Date.now() < deadline; attempt += 1) {
      const callId = `call-lane-retried-${String(attempt)}`
      const result = await host.emit(
        'tools/pre-execute',
        {
          agent: host.agent,
          callId,
          name: 'subagent',
          arguments: args,
        },
        next,
      )
      if ((result as { kind?: string } | undefined)?.kind === 'continue') {
        allowed = result
        allowedCallId = callId
        break
      }
      const reason = (result as { reason?: string } | undefined)?.reason ?? ''
      expect(reason).toContain('workflows state is being prepared')
      expect(reason).not.toContain('already bound')
      expect(reason).not.toContain('already reserved')
      expect(reason).not.toContain('cannot start in that root')
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    expect(allowed).toEqual({ kind: 'continue' })
    expect(allowedCallId).not.toBe('')
    expect(nextCalls).toBe(1)
    const afterAdmission = await host.emit(
      'tools/pre-execute',
      {
        agent: host.agent,
        callId: 'call-lane-after-admission',
        name: 'subagent',
        arguments: args,
      },
      next,
    )
    expect(afterAdmission).toMatchObject({ kind: 'deny' })
    expect((afterAdmission as { readonly reason?: string }).reason).toContain('already admitted')
    expect(nextCalls).toBe(1)
    const common = realpathSync(join(repo, '.git'))
    const reservations = JSON.parse(
      await readFile(join(common, '.dsh', 'lane-roots.json'), 'utf8'),
    ) as {
      reservations: Array<{ callId: string; status: string; root?: string }>
    }
    expect(reservations.reservations).toHaveLength(1)
    expect(reservations.reservations[0]).toMatchObject({
      callId: 'call-lane-original',
      launchCallId: allowedCallId,
      status: 'pending',
    })
    // A restart loses the in-memory rebind; the durable admitted call id still
    // finds the original reservation and rolls the provisional handoff back.
    const restarted = fakeHost(repo)
    applyHost(restarted.ctx as never, {})
    await warmDefinitions(restarted)
    await restarted.emit(
      'tools/result',
      { agent: restarted.agent, callId: allowedCallId, name: 'subagent', arguments: args },
      { isError: true, content: [{ type: 'text', text: 'the child could not start' }] },
    )
    const reservationFile = join(common, '.dsh', 'lane-roots.json')
    await waitUntil(async () => {
      try {
        const parsed = JSON.parse(await readFile(reservationFile, 'utf8')) as {
          readonly reservations?: ReadonlyArray<{ readonly callId?: string }>
        }
        return parsed.reservations?.some((entry) => entry.callId === 'call-lane-original') !== true
      } catch {
        return true
      }
    })
    const handoffFile = join(repo, '.dsh', 'workflows', 'lane-handoff', 'demo.json')
    const handoff = JSON.parse(await readFile(handoffFile, 'utf8')) as {
      readonly lanes?: ReadonlyArray<{ readonly lane?: string; readonly assignment?: string }>
    }
    expect(handoff.lanes).toEqual([])
    const retried = await waitForContinuation(restarted, {
      agent: restarted.agent,
      callId: 'call-lane-after-restart-failure',
      name: 'subagent',
      arguments: args,
    })
    expect(retried).toEqual({ kind: 'continue' })
  })

  it('admits only one of two parallel new-callId retries and calls next once', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const { repo } = await worktreeFixture()
    const host = fakeHost(repo)
    applyHost(host.ctx as never, {})
    await warmDefinitions(host)
    const args = {
      description: 'lane-tag: demo#1. Take the write lane.',
      cwd: '../wt-lane-cutover',
    }
    const common = realpathSync(join(repo, '.git'))
    const reservationFile = join(common, '.dsh', 'lane-roots.json')
    const original = await host.emit(
      'tools/pre-execute',
      { agent: host.agent, callId: 'call-par-original', name: 'subagent', arguments: args },
      async () => ({ kind: 'continue' }),
    )
    expect(original).toMatchObject({ kind: 'deny' })
    await waitUntil(async () => {
      try {
        const parsed = JSON.parse(await readFile(reservationFile, 'utf8')) as {
          readonly reservations?: ReadonlyArray<{ readonly callId?: string }>
        }
        return parsed.reservations?.some((entry) => entry.callId === 'call-par-original') === true
      } catch {
        return false
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    const trigger = await host.emit(
      'tools/pre-execute',
      { agent: host.agent, callId: 'call-par-B', name: 'subagent', arguments: args },
      async () => ({ kind: 'continue' }),
    )
    expect(trigger).toMatchObject({ kind: 'deny' })
    await waitUntil(async () => {
      try {
        const parsed = JSON.parse(await readFile(reservationFile, 'utf8')) as {
          readonly reservations?: ReadonlyArray<{
            readonly callId?: string
            readonly launchCallId?: string
          }>
        }
        return (
          parsed.reservations?.some(
            (entry) => entry.callId === 'call-par-original' && entry.launchCallId === 'call-par-B',
          ) === true
        )
      } catch {
        return false
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    let nextCalls = 0
    const next = async (): Promise<{ readonly kind: 'continue' }> => {
      nextCalls += 1
      return { kind: 'continue' }
    }
    const [first, second] = await Promise.all([
      host.emit(
        'tools/pre-execute',
        { agent: host.agent, callId: 'call-par-B', name: 'subagent', arguments: args },
        next,
      ),
      host.emit(
        'tools/pre-execute',
        { agent: host.agent, callId: 'call-par-C', name: 'subagent', arguments: args },
        next,
      ),
    ])
    expect(nextCalls).toBe(1)
    expect(first).toEqual({ kind: 'continue' })
    expect(second).toMatchObject({ kind: 'deny' })
    const final = JSON.parse(await readFile(reservationFile, 'utf8')) as {
      readonly reservations?: ReadonlyArray<{
        readonly callId?: string
        readonly launchCallId?: string
      }>
    }
    expect(final.reservations).toHaveLength(1)
    expect(final.reservations?.[0]).toMatchObject({
      callId: 'call-par-original',
      launchCallId: 'call-par-B',
    })
  })

  it('returns PENDING fast for a new-callId retry while the lane root lock is held', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const { repo } = await worktreeFixture()
    const host = fakeHost(repo)
    applyHost(host.ctx as never, {})
    await warmDefinitions(host)
    const args = {
      description: 'lane-tag: demo#1. Take the write lane.',
      cwd: '../wt-lane-cutover',
    }
    const common = realpathSync(join(repo, '.git'))
    const reservationFile = join(common, '.dsh', 'lane-roots.json')
    const original = await host.emit(
      'tools/pre-execute',
      { agent: host.agent, callId: 'call-lock-original', name: 'subagent', arguments: args },
      async () => ({ kind: 'continue' }),
    )
    expect(original).toMatchObject({ kind: 'deny' })
    await waitUntil(async () => {
      try {
        const parsed = JSON.parse(await readFile(reservationFile, 'utf8')) as {
          readonly reservations?: ReadonlyArray<{ readonly callId?: string }>
        }
        return parsed.reservations?.some((entry) => entry.callId === 'call-lock-original') === true
      } catch {
        return false
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    const lock = join(common, '.dsh', 'lane-roots.lock')
    await mkdir(lock, { recursive: true })
    await writeFile(join(lock, 'owner.json'), JSON.stringify({ token: 'held', pid: process.pid }))
    const payload = {
      agent: host.agent,
      callId: 'call-lock-retry',
      name: 'subagent',
      arguments: args,
    }
    try {
      const started = performance.now()
      const first = await host.emit('tools/pre-execute', payload, async () => ({
        kind: 'continue',
      }))
      const elapsed = performance.now() - started
      expect(first).toMatchObject({ kind: 'deny' })
      expect((first as { readonly reason?: string }).reason).toContain(
        'workflows state is being prepared',
      )
      expect(elapsed).toBeLessThan(500)
      const secondStarted = performance.now()
      const second = await host.emit('tools/pre-execute', payload, async () => ({
        kind: 'continue',
      }))
      const secondElapsed = performance.now() - secondStarted
      expect(second).toMatchObject({ kind: 'deny' })
      expect((second as { readonly reason?: string }).reason).toContain(
        'workflows state is being prepared',
      )
      expect(secondElapsed).toBeLessThan(500)
    } finally {
      await rm(lock, { recursive: true, force: true })
    }
    expect(await waitForContinuation(host, payload)).toEqual({ kind: 'continue' })
    const reservations = JSON.parse(await readFile(reservationFile, 'utf8')) as {
      readonly reservations?: ReadonlyArray<{
        readonly callId?: string
        readonly launchCallId?: string
      }>
    }
    expect(reservations.reservations?.[0]).toMatchObject({
      callId: 'call-lock-original',
      launchCallId: 'call-lock-retry',
    })
  })

  it('does not await the write-lane root reservation inside tools/pre-execute', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const { repo } = await worktreeFixture()
    const host = fakeHost(repo)
    applyHost(host.ctx as never, {})
    await warmDefinitions(host)
    // Hold the shared lane-root lock so a handler that awaited reservation would block.
    const common = realpathSync(join(repo, '.git'))
    const lock = join(common, '.dsh', 'lane-roots.lock')
    await mkdir(lock, { recursive: true })
    await writeFile(join(lock, 'owner.json'), JSON.stringify({ token: 'held', pid: process.pid }))
    const payload = {
      agent: host.agent,
      callId: 'call-lane-held',
      name: 'subagent',
      arguments: {
        description: 'lane-tag: demo#1. Take the write lane.',
        cwd: '../wt-lane-cutover',
      },
    }
    try {
      const startedAt = performance.now()
      const first = await host.emit('tools/pre-execute', payload, async () => ({
        kind: 'continue',
      }))
      const elapsed = performance.now() - startedAt
      expect(first).toMatchObject({ kind: 'deny' })
      expect((first as { reason?: string }).reason).toContain('workflows state is being prepared')
      expect(elapsed).toBeLessThan(1_500)
    } finally {
      await rm(lock, { recursive: true, force: true })
    }
    const allowed = await waitForContinuation(host, payload)
    expect(allowed).toEqual({ kind: 'continue' })
    const reservations = JSON.parse(
      await readFile(join(common, '.dsh', 'lane-roots.json'), 'utf8'),
    ) as { reservations: Array<{ callId: string; status: string }> }
    expect(reservations.reservations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ callId: 'call-lane-held', status: 'pending' }),
      ]),
    )
  })

  it('discards a prepared write-lane allow when the same callId replays another cwd', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const { repo } = await worktreeFixture()
    const host = fakeHost(repo)
    applyHost(host.ctx as never, {})
    await warmDefinitions(host)
    const payload = {
      agent: host.agent,
      callId: 'call-replay',
      name: 'subagent',
      arguments: {
        description: 'lane-tag: demo#1. Take the write lane.',
        cwd: '../wt-lane-cutover',
      },
    }
    expect(await waitForContinuation(host, payload)).toEqual({ kind: 'continue' })
    // Replaying the consumed callId with a new destination must never reuse the
    // prepared allow bound to the sibling worktree root.
    const replay = {
      ...payload,
      arguments: { ...payload.arguments, cwd: '.' },
    }
    const firstReplay = await host.emit('tools/pre-execute', replay, async () => ({
      kind: 'continue',
    }))
    expect(firstReplay).toMatchObject({ kind: 'deny' })
    let last = firstReplay
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline) {
      last = await host.emit('tools/pre-execute', replay, async () => ({
        kind: 'continue',
      }))
      const result = last as { readonly kind?: string; readonly reason?: string }
      expect(result.kind, JSON.stringify(result)).not.toBe('continue')
      if (result.reason?.includes('lead root') === true) break
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    const final = last as { readonly kind?: string; readonly reason?: string }
    expect(final.kind).toBe('deny')
    expect(final.reason).toContain('lead root')
  })

  it('rejects a retargeted junction between preparation and retry', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const { repo, sibling } = await worktreeFixture()
    const parent = dirname(repo)
    execFileSync('git', ['worktree', 'add', '../wt-lane-cutover-b', '-b', 'wt-lane-cutover-b'], {
      cwd: repo,
      stdio: 'ignore',
    })
    const second = join(parent, 'wt-lane-cutover-b')
    const targetA = await realpath(sibling)
    const targetB = await realpath(second)
    const linkPath = join(parent, 'lane-link')
    const linkType = process.platform === 'win32' ? 'junction' : 'dir'
    await symlink(targetA, linkPath, linkType)
    const host = fakeHost(repo)
    applyHost(host.ctx as never, {})
    await warmDefinitions(host)
    const payload = {
      agent: host.agent,
      callId: 'call-junction',
      name: 'subagent',
      arguments: {
        description: 'lane-tag: demo#1. Take the write lane.',
        cwd: '../lane-link',
      },
    }
    const first = await host.emit('tools/pre-execute', payload, async () => ({
      kind: 'continue',
    }))
    expect(first).toMatchObject({ kind: 'deny' })
    expect((first as { readonly reason?: string }).reason).toContain(
      'workflows state is being prepared',
    )
    // Wait for background preparation to reserve the canonical sibling root
    // without consuming the prepared decision.
    const common = realpathSync(join(repo, '.git'))
    const reservationFile = join(common, '.dsh', 'lane-roots.json')
    await waitUntil(async () => {
      try {
        const parsed = JSON.parse(await readFile(reservationFile, 'utf8')) as {
          readonly reservations?: ReadonlyArray<{ readonly callId?: string }>
        }
        return parsed.reservations?.some((entry) => entry.callId === 'call-junction') === true
      } catch {
        return false
      }
    })
    // Retarget the junction to another worktree while the cwd string stays the same.
    await removeDirectoryLink(linkPath)
    await symlink(targetB, linkPath, linkType)
    let last: unknown
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline) {
      last = await host.emit('tools/pre-execute', payload, async () => ({
        kind: 'continue',
      }))
      const result = last as { readonly kind?: string; readonly reason?: string }
      expect(result.kind, JSON.stringify(result)).not.toBe('continue')
      if (result.reason?.includes('already holds a reservation') === true) break
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    const final = last as { readonly kind?: string; readonly reason?: string }
    expect(final.kind).toBe('deny')
    expect(final.reason).toContain('already holds a reservation')
  })
})
