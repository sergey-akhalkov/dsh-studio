import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EXPLORE_CONTEXT_START } from '../src/host/explore-context.ts'
import { registerExploreContextSync } from '../src/host/explore-sync.ts'

const GUIDANCE = [
  '## DSH Explore collaboration',
  'The lead and Codex produce independent drafts, then the lead merges the best ideas.',
].join('\n')

const temporary: string[] = []

function project(config = 'schema: spec-driven\ncontext: |\n  User text\n'): {
  workspace: string
  cacheDir: string
  configPath: string
} {
  const root = mkdtempSync(join(tmpdir(), 'dsh-openspec-sync-'))
  temporary.push(root)
  const workspace = join(root, 'project')
  const cacheDir = join(root, 'cache')
  mkdirSync(join(workspace, 'openspec'), { recursive: true })
  const configPath = join(workspace, 'openspec', 'config.yaml')
  writeFileSync(configPath, config)
  return { workspace, cacheDir, configPath }
}

function workspaceKey(workspace: string): string {
  return createHash('sha256').update(realpathSync.native(workspace)).digest('hex').slice(0, 16)
}

interface Harness {
  readonly ctx: unknown
  readonly monitor: ReturnType<typeof registerExploreContextSync>
  readonly warnings: string[]
  readonly sessions: Map<object, string>
  step(agent: object, signal?: AbortSignal): Promise<{ result: unknown; nextCalled: boolean }>
  dispose(): void
}

function harness(options: {
  readonly cacheDir: string
  readonly sessions?: Map<object, string>
  readonly withHook?: boolean
}): Harness {
  const sessions = options.sessions ?? new Map<object, string>()
  const warnings: string[] = []
  const preStep: Array<
    (
      payload: { readonly agent: object; readonly signal?: AbortSignal },
      next: () => Promise<unknown>,
    ) => Promise<unknown>
  > = []
  const cleanups: Array<() => void> = []
  const workingDirectory = {
    get(session: object) {
      const workspace = sessions.get(session)
      if (workspace === undefined) throw new Error('session workspace is unavailable')
      return workspace
    },
  }
  const ctx = {
    get(name: string) {
      return name === 'workingDirectory' ? workingDirectory : undefined
    },
    effect(callback: () => () => void) {
      const cleanup = callback()
      cleanups.push(cleanup)
      return cleanup
    },
    logger: {
      warn(message: string) {
        warnings.push(message)
      },
    },
    ...(options.withHook === false
      ? {}
      : {
          on(event: string, handler: (...args: never[]) => unknown) {
            if (event === 'agent/pre-step') preStep.push(handler as never)
            return () => {}
          },
        }),
  }
  const monitor = registerExploreContextSync(
    ctx as never,
    {
      config: { cacheDir: options.cacheDir },
    } as never,
    GUIDANCE,
  )
  return {
    ctx,
    monitor,
    warnings,
    sessions,
    async step(agent, signal) {
      const handler = preStep[0]
      if (handler === undefined) throw new Error('pre-step hook was not registered')
      let nextCalled = false
      const result = await handler(
        { agent, ...(signal === undefined ? {} : { signal }) },
        async () => {
          nextCalled = true
          return 'next-result'
        },
      )
      return { result, nextCalled }
    },
    dispose() {
      for (const cleanup of cleanups.splice(0)) cleanup()
    },
  }
}

afterEach(() => {
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('Explore context pre-step synchronization', () => {
  it('updates before next, reuses the success window, and reports unchanged for a new agent', async () => {
    const { workspace, cacheDir, configPath } = project()
    const agent = { session: {} }
    const sessions = new Map([[agent.session, workspace]])
    const h = harness({ cacheDir, sessions })
    const key = workspaceKey(workspace)
    expect(h.monitor.status(key).state).toBe('not-checked')

    const first = await h.step(agent)
    expect(first).toEqual({ result: 'next-result', nextCalled: true })
    expect(h.monitor.status(key).state).toBe('updated')
    expect(readFileSync(configPath, 'utf8')).toContain(EXPLORE_CONTEXT_START)
    const afterFirst = readFileSync(configPath)

    const repeated = await h.step(agent)
    expect(repeated.nextCalled).toBe(true)
    expect(readFileSync(configPath)).toEqual(afterFirst)
    expect(h.monitor.status(key).state).toBe('updated')

    const nextAgent = { session: {} }
    sessions.set(nextAgent.session, workspace)
    const unchanged = await h.step(nextAgent)
    expect(unchanged.nextCalled).toBe(true)
    expect(readFileSync(configPath)).toEqual(afterFirst)
    expect(h.monitor.status(key).state).toBe('unchanged')
  })

  it('keeps statuses scoped to a workspace and re-resolves the session workspace', async () => {
    const first = project()
    const second = project()
    const agent = { session: {} }
    const sessions = new Map([[agent.session, first.workspace]])
    const h = harness({ cacheDir: first.cacheDir, sessions })
    const firstKey = workspaceKey(first.workspace)
    const secondKey = workspaceKey(second.workspace)
    expect(h.monitor.status(secondKey).state).toBe('not-checked')

    await h.step(agent)
    expect(h.monitor.status(firstKey).state).toBe('updated')
    expect(h.monitor.status(secondKey).state).toBe('not-checked')

    sessions.set(agent.session, second.workspace)
    await h.step(agent)
    expect(h.monitor.status(secondKey).state).toBe('updated')
    expect(readFileSync(second.configPath, 'utf8')).toContain(EXPLORE_CONTEXT_START)
  })

  it('continues after a conflict, backs off that agent, and retries with a new agent', async () => {
    const { workspace, cacheDir, configPath } = project(
      [
        'schema: spec-driven',
        'context: |',
        `  ${EXPLORE_CONTEXT_START}`,
        '  first',
        `  ${EXPLORE_CONTEXT_START}`,
        '  <!-- dsh-studio:openspec-explore:end -->',
        '',
      ].join('\n'),
    )
    const agent = { session: {} }
    const sessions = new Map([[agent.session, workspace]])
    const h = harness({ cacheDir, sessions })
    const key = workspaceKey(workspace)

    const failed = await h.step(agent)
    expect(failed.nextCalled).toBe(true)
    expect(h.monitor.status(key).state).toBe('error')

    writeFileSync(configPath, 'schema: spec-driven\ncontext: |\n  Fixed user text\n')
    const backedOff = await h.step(agent)
    expect(backedOff.nextCalled).toBe(true)
    expect(readFileSync(configPath, 'utf8')).toContain('Fixed user text')
    expect(readFileSync(configPath, 'utf8')).not.toContain(EXPLORE_CONTEXT_START)
    expect(h.monitor.status(key).state).toBe('error')

    const retryAgent = { session: {} }
    sessions.set(retryAgent.session, workspace)
    await h.step(retryAgent)
    expect(h.monitor.status(key).state).toBe('updated')
    expect(readFileSync(configPath, 'utf8')).toContain(EXPLORE_CONTEXT_START)
    expect(h.warnings.length).toBeGreaterThan(0)
  })

  it('runs next for missing projects and reports skipped', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-openspec-sync-empty-'))
    temporary.push(root)
    const workspace = join(root, 'empty')
    mkdirSync(workspace, { recursive: true })
    const agent = { session: {} }
    const sessions = new Map([[agent.session, workspace]])
    const h = harness({ cacheDir: join(root, 'cache'), sessions })
    const result = await h.step(agent)
    expect(result).toEqual({ result: 'next-result', nextCalled: true })
    expect(h.monitor.status(workspaceKey(workspace)).state).toBe('skipped')
    expect(() => readFileSync(join(workspace, 'openspec', 'config.yaml'))).toThrow()
  })

  it('continues after cancellation and disposal without writing project files', async () => {
    const cancelledProject = project('schema: spec-driven\n')
    const agent = { session: {} }
    const sessions = new Map([[agent.session, cancelledProject.workspace]])
    const first = harness({ cacheDir: cancelledProject.cacheDir, sessions })
    const controller = new AbortController()
    controller.abort()
    const cancelled = await first.step(agent, controller.signal)
    expect(cancelled.nextCalled).toBe(true)
    expect(first.monitor.status(workspaceKey(cancelledProject.workspace)).state).toBe('error')
    expect(readFileSync(cancelledProject.configPath, 'utf8')).not.toContain(EXPLORE_CONTEXT_START)

    const disposedProject = project('schema: spec-driven\n')
    const another = { session: {} }
    const anotherSessions = new Map([[another.session, disposedProject.workspace]])
    const second = harness({ cacheDir: disposedProject.cacheDir, sessions: anotherSessions })
    second.dispose()
    const afterDispose = await second.step(another)
    expect(afterDispose.nextCalled).toBe(true)
    expect(readFileSync(disposedProject.configPath, 'utf8')).not.toContain(EXPLORE_CONTEXT_START)
  })

  it('reports unavailable when the host does not expose the optional hook', () => {
    const { workspace, cacheDir } = project()
    const h = harness({ cacheDir, sessions: new Map(), withHook: false })
    expect(h.monitor.status(workspaceKey(workspace))).toEqual({
      state: 'unavailable',
      message: 'The Host does not provide the optional pre-step hook.',
    })
  })

  it('times out a held lock after five seconds, calls next, and does not publish late', async () => {
    const { workspace, cacheDir, configPath } = project('schema: spec-driven\n')
    const agent = { session: {} }
    const sessions = new Map([[agent.session, workspace]])
    const h = harness({ cacheDir, sessions })
    const key = workspaceKey(workspace)
    const configKey = createHash('sha256')
      .update(realpathSync.native(configPath))
      .digest('hex')
      .slice(0, 16)
    const lock = join(tmpdir(), 'dsh-studio-openspec-locks', `${configKey}.lock`)
    mkdirSync(lock, { recursive: true })
    vi.useFakeTimers()
    try {
      const pending = h.step(agent)
      await vi.advanceTimersByTimeAsync(5_100)
      const result = await pending
      expect(result.nextCalled).toBe(true)
      expect(h.monitor.status(key)).toMatchObject({ state: 'error' })
      expect(h.monitor.status(key).message).toMatch(/timed out after 5 seconds/u)
      rmSync(lock, { recursive: true, force: true })
      await vi.advanceTimersByTimeAsync(100)
      expect(readFileSync(configPath, 'utf8')).not.toContain(EXPLORE_CONTEXT_START)
    } finally {
      vi.useRealTimers()
      rmSync(lock, { recursive: true, force: true })
    }
  })

  it('coalesces two agents synchronizing the same workspace', async () => {
    const { workspace, cacheDir, configPath } = project('schema: spec-driven\n')
    const first = { session: {} }
    const second = { session: {} }
    const sessions = new Map([
      [first.session, workspace],
      [second.session, workspace],
    ])
    const h = harness({ cacheDir, sessions })
    const [a, b] = await Promise.all([h.step(first), h.step(second)])
    expect(a.nextCalled).toBe(true)
    expect(b.nextCalled).toBe(true)
    expect(h.monitor.latest().state).toBe('updated')
    expect(
      readFileSync(configPath, 'utf8').match(new RegExp(EXPLORE_CONTEXT_START, 'gu')),
    ).toHaveLength(1)
  })

  it('keeps concurrent synchronizations for two different projects independent', async () => {
    const first = project('schema: spec-driven\ncontext: |\n  First project text.\n')
    const second = project('schema: spec-driven\ncontext: |\n  Second project text.\n')
    const firstAgent = { session: {} }
    const secondAgent = { session: {} }
    const sessions = new Map([
      [firstAgent.session, first.workspace],
      [secondAgent.session, second.workspace],
    ])
    const h = harness({ cacheDir: first.cacheDir, sessions })
    const [a, b] = await Promise.all([h.step(firstAgent), h.step(secondAgent)])
    expect(a.nextCalled).toBe(true)
    expect(b.nextCalled).toBe(true)
    expect(readFileSync(first.configPath, 'utf8')).toContain('First project text.')
    expect(readFileSync(first.configPath, 'utf8')).not.toContain('Second project text.')
    expect(readFileSync(second.configPath, 'utf8')).toContain('Second project text.')
    expect(readFileSync(second.configPath, 'utf8')).not.toContain('First project text.')
    expect(h.monitor.status(workspaceKey(first.workspace)).state).toBe('updated')
    expect(h.monitor.status(workspaceKey(second.workspace)).state).toBe('updated')
  })

  it('cancels a pending old binding when a session switches workspaces', async () => {
    const first = project('schema: spec-driven\n')
    const second = project('schema: spec-driven\n')
    const agent = { session: {} }
    const sessions = new Map([[agent.session, first.workspace]])
    const h = harness({ cacheDir: first.cacheDir, sessions })
    const firstConfigKey = createHash('sha256')
      .update(realpathSync.native(first.configPath))
      .digest('hex')
      .slice(0, 16)
    const lock = join(tmpdir(), 'dsh-studio-openspec-locks', `${firstConfigKey}.lock`)
    mkdirSync(lock, { recursive: true })
    try {
      const oldStep = h.step(agent)
      await new Promise((resolve) => setTimeout(resolve, 25))
      sessions.set(agent.session, second.workspace)
      const next = await h.step(agent)
      expect(next.nextCalled).toBe(true)
      expect(readFileSync(second.configPath, 'utf8')).toContain(EXPLORE_CONTEXT_START)
      const old = await oldStep
      expect(old.nextCalled).toBe(true)
      expect(readFileSync(first.configPath, 'utf8')).not.toContain(EXPLORE_CONTEXT_START)
      expect(h.monitor.status(workspaceKey(first.workspace)).state).toBe('not-checked')
      expect(h.monitor.status(workspaceKey(second.workspace)).state).toBe('updated')
      rmSync(lock, { recursive: true, force: true })
      await new Promise((resolve) => setTimeout(resolve, 25))
      expect(readFileSync(first.configPath, 'utf8')).not.toContain(EXPLORE_CONTEXT_START)
    } finally {
      rmSync(lock, { recursive: true, force: true })
    }
  })

  it('aborts a pending lock wait on disposal without publishing status or writes', async () => {
    const { workspace, cacheDir, configPath } = project('schema: spec-driven\n')
    const agent = { session: {} }
    const sessions = new Map([[agent.session, workspace]])
    const h = harness({ cacheDir, sessions })
    const configKey = createHash('sha256')
      .update(realpathSync.native(configPath))
      .digest('hex')
      .slice(0, 16)
    const lock = join(tmpdir(), 'dsh-studio-openspec-locks', `${configKey}.lock`)
    mkdirSync(lock, { recursive: true })
    try {
      const pending = h.step(agent)
      await new Promise((resolve) => setTimeout(resolve, 25))
      h.dispose()
      const result = await pending
      expect(result.nextCalled).toBe(true)
      expect(h.monitor.status(workspaceKey(workspace)).state).toBe('not-checked')
      rmSync(lock, { recursive: true, force: true })
      await new Promise((resolve) => setTimeout(resolve, 25))
      expect(readFileSync(configPath, 'utf8')).not.toContain(EXPLORE_CONTEXT_START)
    } finally {
      rmSync(lock, { recursive: true, force: true })
    }
  })

  it('keeps the managed block and backups after disposal', async () => {
    const { workspace, cacheDir, configPath } = project()
    const agent = { session: {} }
    const sessions = new Map([[agent.session, workspace]])
    const h = harness({ cacheDir, sessions })
    const reportPath = join(workspace, '.tmp', 'answers', 'explore.html')
    const skillPath = join(workspace, '.agents', 'skills', 'openspec-explore', 'SKILL.md')
    mkdirSync(join(workspace, '.tmp', 'answers'), { recursive: true })
    mkdirSync(join(workspace, '.agents', 'skills', 'openspec-explore'), { recursive: true })
    writeFileSync(reportPath, '<html>report</html>')
    writeFileSync(skillPath, 'official skill')
    await h.step(agent)
    const before = readFileSync(configPath)
    const preview = h.monitor.status(workspaceKey(workspace))
    expect(preview.state).toBe('updated')
    expect(preview.backupPath).toBeDefined()
    const backup = readFileSync(preview.backupPath ?? '')
    const metadataPath = join(dirname(dirname(preview.backupPath ?? '')), 'meta.json')
    const metadata = readFileSync(metadataPath)
    expect(readFileSync(configPath, 'utf8')).toContain(EXPLORE_CONTEXT_START)
    h.dispose()
    expect(readFileSync(configPath)).toEqual(before)
    expect(readFileSync(configPath, 'utf8')).toContain(EXPLORE_CONTEXT_START)
    expect(readFileSync(preview.backupPath ?? '')).toEqual(backup)
    expect(readFileSync(metadataPath)).toEqual(metadata)
    expect(readFileSync(reportPath, 'utf8')).toBe('<html>report</html>')
    expect(readFileSync(skillPath, 'utf8')).toBe('official skill')
  })
})
