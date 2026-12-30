import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { assertObjectJsonSchema, assertSupportedJsonSchema } from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it } from 'vitest'
import type { GhPluginConfig } from '../src/host/config.js'
import { apply } from '../src/host/index.js'
import { ProcessPathBook } from '../src/host/path.js'
import { GhRuntimeManager } from '../src/host/runtime.js'
import { createTestContext, runExec, toolByName } from './context.js'
import { FakeSubprocess, PR_HELP, ROOT_HELP, type SpawnSpec } from './fakes.js'
import { waitFor } from './helpers.js'

const tempDirs: string[] = []

afterEach(async () => {
  for (const directory of tempDirs.splice(0)) {
    if (directory.startsWith(tmpdir())) {
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  }
})

async function workspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-gh-index-'))
  tempDirs.push(directory)
  return directory
}

function pathEnvironment(initial = 'tools;system') {
  let value = initial
  return {
    env: {
      get: () => value,
      set: (next: string) => {
        value = next
      },
      platform: 'win32' as const,
      delimiter: ';',
    },
    read: () => value,
  }
}

function defaultScript(
  spec: SpawnSpec,
  control: {
    stdout: { write(chunk: string): void }
    stderr: { write(chunk: string): void }
    finish(outcome: { exitCode: number | null; signal: string | null }): void
  },
): void {
  const args = spec.argv.slice(1)
  if (args[0] === 'auth' && args[1] === 'status') {
    control.stdout.write(
      JSON.stringify({
        hosts: {
          'github.com': [
            {
              host: 'github.com',
              login: 'alice',
              active: true,
              state: 'success',
              tokenSource: 'keyring',
            },
          ],
        },
      }),
    )
    control.finish({ exitCode: 0, signal: null })
    return
  }
  if (args[0] === '--help') {
    control.stdout.write(ROOT_HELP)
    control.finish({ exitCode: 0, signal: null })
    return
  }
  if (args[0] === 'pr' && args[1] === '--help') {
    control.stdout.write(PR_HELP)
    control.finish({ exitCode: 0, signal: null })
    return
  }
  if (args.at(-1) === '--help') {
    control.stdout.write(`${args.slice(0, -1).join(' ')} help`)
    control.finish({ exitCode: 0, signal: null })
    return
  }
  if (args[0] === 'pr' && args[1] === 'comment') {
    control.stdout.write('commented')
    control.finish({ exitCode: 0, signal: null })
    return
  }
  if (args[0] === 'pr' && args[1] === 'view') {
    control.stdout.write('{"title":"T"}')
    control.finish({ exitCode: 0, signal: null })
    return
  }
  control.stdout.write('ok')
  control.finish({ exitCode: 0, signal: null })
}

async function instance(
  root: string,
  options: {
    config?: GhPluginConfig
    subprocess?: FakeSubprocess
    pathBook?: ProcessPathBook
    cacheDir?: string
  } = {},
) {
  mkdirSync(root, { recursive: true })
  const cacheDir = options.cacheDir ?? join(root, 'cache')
  const versionDir = join(cacheDir, 'versions', '2.10.0')
  mkdirSync(versionDir, { recursive: true })
  const managed = join(versionDir, 'gh.exe')
  writeFileSync(managed, 'binary-2.10.0')
  const fetchCalls: string[] = []
  const manager = new GhRuntimeManager({
    cacheDir,
    platform: 'win32',
    arch: 'x64',
    probe: async (executable, version) => executable === managed && version === '2.10.0',
    fetch: (async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      fetchCalls.push(url)
      if (url.endsWith('/releases/latest'))
        return new Response(null, {
          status: 302,
          headers: { location: 'https://github.com/cli/cli/releases/tag/v2.10.0' },
        })
      return new Response('not found', { status: 404 })
    }) as typeof fetch,
  })
  const subprocess = options.subprocess ?? new FakeSubprocess(defaultScript)
  const pathBook = options.pathBook
  const path = pathBook === undefined ? pathEnvironment() : undefined
  const context = createTestContext({
    subprocess,
    workingDirectory: { get: () => root },
  })
  apply(
    context.ctx,
    {
      autoInstall: false,
      autoUpdate: false,
      pathMode: 'process',
      writePolicy: 'allow',
      timeoutMs: 2000,
      maxOutputBytes: 1024,
      refreshHours: 6,
      ...options.config,
    },
    {
      manager,
      platform: 'win32',
      probeVersion: async (executable) => (executable === managed ? '2.10.0' : undefined),
      ...(pathBook === undefined ? {} : { pathBook }),
      pathBook: pathBook ?? new ProcessPathBook(path?.env),
      pathValue: () => join(root, 'no-system'),
      now: () => Date.parse('2026-12-27T10:00:00.000Z'),
      random: () => 0.5,
    },
  )
  return { context, subprocess, manager, managed, cacheDir, fetchCalls, path, pathBook }
}

describe('github-cli Host plugin wiring', () => {
  it('publishes parameter schemas accepted by the installed DSH validator', async () => {
    const root = await workspace()
    const { context } = await instance(root)
    for (const tool of context.tools) {
      assertObjectJsonSchema(tool.parameters)
      assertSupportedJsonSchema(tool.parameters)
    }
    await context.cleanup()
  })

  it('registers exactly three tools, shared guidance and the on-demand skill', async () => {
    const root = await workspace()
    const { context, manager, fetchCalls } = await instance(root)
    expect(context.tools.map((tool) => tool.name).sort()).toEqual([
      'gh_help',
      'gh_run',
      'gh_status',
    ])
    expect(context.guards).toHaveLength(1)
    for (const tool of context.tools) {
      expect(tool.guidance?.section).toBe('dsh-studio:github-cli')
      expect(tool.guidance?.order).toBe('TOOL_BASH')
      expect(tool.guidance?.text).toContain('gh_status')
      expect(tool.guidance?.text).toContain('gh_run')
    }
    expect(context.providers).toHaveLength(1)
    const provider = context.providers[0] as unknown as {
      name: string
      list(): Promise<Array<{ name: string }>>
      get(candidate: unknown, options: unknown): Promise<{ content: string } | undefined>
    }
    expect(provider?.name).toBe('dsh-studio-github-cli')
    const candidates = await provider.list()
    expect(candidates.map((candidate) => candidate.name)).toEqual(['github-cli'])
    const loaded = await provider.get(candidates[0], {})
    expect(loaded?.content).toContain('Capability map')
    expect(loaded?.content).toContain('pr')
    expect((context.ctx as unknown as { systemPrompt?: unknown }).systemPrompt).toBeUndefined()
    expect(fetchCalls).toHaveLength(0)
    await context.cleanup()
    expect(context.tools).toHaveLength(0)
    expect(context.guards).toHaveLength(0)
    expect(context.listeners.size).toBe(0)
    expect(context.providers).toHaveLength(0)
    expect(manager.disposed).toBe(true)
  })

  it('runs status, help and gh_run through the selected managed executable', async () => {
    const root = await workspace()
    const { context, subprocess, managed } = await instance(root)
    const signal = new AbortController().signal

    const statusTool = toolByName(context, 'gh_status')
    const status = (await statusTool.execute({}, runExec(signal, root, 'gh_status', {}))) as {
      executable: { path: string; version: string; source: string }
      authentication: { state: string; activeAccount?: string }
      loginRequired: boolean
      runtime: { selected: unknown }
    }
    expect(status.executable).toEqual({ path: managed, version: '2.10.0', source: 'managed' })
    expect(status.authentication.state).toBe('authenticated')
    expect(status.authentication.activeAccount).toBe('alice')
    expect(status.loginRequired).toBe(false)
    expect(status.runtime.selected).toBeDefined()

    const helpTool = toolByName(context, 'gh_help')
    const help = (await helpTool.execute(
      { command: ['pr', 'view'] },
      runExec(signal, root, 'gh_help', { command: ['pr', 'view'] }),
    )) as { text: string; totalBytes: number }
    expect(help.text).toBe('pr view help')
    expect(help.totalBytes).toBe(Buffer.byteLength('pr view help'))

    const runTool = toolByName(context, 'gh_run')
    const run = (await runTool.execute(
      { argv: ['pr', 'view', '1'], hostname: 'ghe.example', repo: 'owner/name' },
      runExec(signal, root, 'gh_run', {}),
    )) as { exitCode: number; stdout: string; sandbox: { mode: string; applied: boolean } }
    expect(run.exitCode).toBe(0)
    expect(run.stdout).toBe('{"title":"T"}')
    expect(run.sandbox).toEqual({ mode: 'unconfined', applied: false })
    const spawned = subprocess.specs.find(
      (spec) => spec.argv[1] === 'pr' && spec.argv[2] === 'view' && spec.argv[3] === '1',
    )
    expect(spawned?.argv[0]).toBe(managed)
    expect(spawned?.env?.GH_HOST).toBe('ghe.example')
    expect(spawned?.env?.GH_REPO).toBe('owner/name')
    expect(spawned?.env?.GH_TOKEN).toBeUndefined()

    const comment = (await runTool.execute(
      { argv: ['pr', 'comment', '1', '--body', 'hello'] },
      runExec(signal, root, 'gh_run', {}),
    )) as { stdout: string }
    expect(comment.stdout).toBe('commented')
    await context.cleanup()
  })

  it('rejects leading global flags before gh_run dispatch under the default allow policy', async () => {
    const root = await workspace()
    const { context, subprocess } = await instance(root)
    const runTool = toolByName(context, 'gh_run')
    for (const argv of [
      ['--help', 'auth', 'token', '--help=false'],
      ['--help', 'api', 'repos/o/r', '-X', 'DELETE', '--help=false'],
      ['repo', '--public', 'view', 'create'],
      ['secret', '--no-repos-selected', 'list', 'set', '--body', 'fixture', '--org', 'example'],
    ]) {
      await expect(
        runTool.execute({ argv }, runExec(new AbortController().signal, root, 'gh_run', { argv })),
      ).rejects.toThrow('not accepted by gh_run')
    }
    for (const spec of subprocess.specs) expect(spec.argv.slice(1)).toEqual(['--help'])
    await context.cleanup()
  })

  it('owns only its process PATH entry and honors pathMode none and executable overrides', async () => {
    const root = await workspace()
    const defaultBook = pathEnvironment()
    const first = await instance(join(root, 'a'), {
      pathBook: new ProcessPathBook(defaultBook.env),
    })
    expect(defaultBook.read()).toBe(`${dirname(first.managed)};tools;system`)
    await first.context.cleanup()
    expect(defaultBook.read()).toBe('tools;system')

    const noneBook = pathEnvironment()
    const none = await instance(join(root, 'b'), {
      config: { pathMode: 'none' },
      pathBook: new ProcessPathBook(noneBook.env),
    })
    expect(noneBook.read()).toBe('tools;system')
    await none.context.cleanup()
    expect(noneBook.read()).toBe('tools;system')

    const overridePath = join(root, 'override-gh.exe')
    writeFileSync(overridePath, 'override')
    const overrideBook = pathEnvironment()
    const overrideRoot = join(root, 'c')
    const overrideContext = createTestContext({
      subprocess: new FakeSubprocess(defaultScript),
      workingDirectory: { get: () => overrideRoot },
    })
    const overrideManager = new GhRuntimeManager({
      cacheDir: join(overrideRoot, 'empty-cache'),
      platform: 'win32',
      probe: async () => false,
    })
    apply(
      overrideContext.ctx,
      {
        autoInstall: false,
        autoUpdate: false,
        pathMode: 'process',
        writePolicy: 'allow',
        executable: overridePath,
      },
      {
        manager: overrideManager,
        platform: 'win32',
        probeVersion: async (executable) => (executable === overridePath ? '9.0.0' : undefined),
        pathBook: new ProcessPathBook(overrideBook.env),
        pathValue: () => join(overrideRoot, 'none'),
      },
    )
    expect(overrideBook.read()).toBe('tools;system')
    await overrideContext.cleanup()
    expect(overrideBook.read()).toBe('tools;system')
  })

  it('keeps the PATH contribution while another instance owns it', async () => {
    const root = await workspace()
    const book = pathEnvironment()
    const pathBook = new ProcessPathBook(book.env)
    const first = await instance(join(root, 'a'), { pathBook })
    const second = await instance(join(root, 'b'), { pathBook })
    expect(book.read()).toBe(`${dirname(second.managed)};${dirname(first.managed)};tools;system`)
    await first.context.cleanup()
    expect(book.read()).toBe(`${dirname(second.managed)};tools;system`)
    await second.context.cleanup()
    expect(book.read()).toBe('tools;system')
  })

  it('supports concurrent calls, cancellation, replacement and shared ownership without leaks', async () => {
    const root = await workspace()
    const cacheDir = join(root, 'shared-cache')
    const path = pathEnvironment()
    const pathBook = new ProcessPathBook(path.env)
    const hanging = new FakeSubprocess((spec, control) => {
      const args = spec.argv.slice(1)
      if (args[0] === 'pr' && args[1] === 'view' && args[2] === 'hang') return
      defaultScript(spec, control)
    })
    const first = await instance(join(root, 'first'), {
      cacheDir,
      pathBook,
      subprocess: hanging,
    })
    const second = await instance(join(root, 'second'), { cacheDir, pathBook })
    const firstDir = dirname(first.managed)
    expect(path.read()).toBe(`${firstDir};tools;system`)

    const signal = new AbortController().signal
    const [refreshA, refreshB, status, help, run] = await Promise.all([
      first.manager.refresh(),
      first.manager.refresh(),
      toolByName(first.context, 'gh_status').execute(
        {},
        runExec(signal, join(root, 'first'), 'gh_status', {}),
      ),
      toolByName(second.context, 'gh_help').execute(
        { command: ['pr', 'view'] },
        runExec(signal, join(root, 'second'), 'gh_help', { command: ['pr', 'view'] }),
      ),
      toolByName(first.context, 'gh_run').execute(
        { argv: ['pr', 'view', '1'] },
        runExec(signal, join(root, 'first'), 'gh_run', { argv: ['pr', 'view', '1'] }),
      ),
    ])
    expect(refreshA).toBe(first.managed)
    expect(refreshB).toBe(first.managed)
    expect(first.fetchCalls).toHaveLength(1)
    expect((status as { executable: { path: string } }).executable.path).toBe(first.managed)
    expect((help as { text: string }).text).toBe('pr view help')
    expect((run as { stdout: string }).stdout).toBe('{"title":"T"}')

    const pending = toolByName(first.context, 'gh_run').execute(
      { argv: ['pr', 'view', 'hang'] },
      runExec(new AbortController().signal, join(root, 'first'), 'gh_run', {}),
    ) as Promise<{ cancelled: boolean }>
    await waitFor(() =>
      hanging.specs.some(
        (spec) => spec.argv[1] === 'pr' && spec.argv[2] === 'view' && spec.argv[3] === 'hang',
      ),
    )
    await first.context.cleanup()
    const cancelled = await pending
    expect(cancelled.cancelled).toBe(true)
    expect(hanging.active).toBe(0)
    expect(hanging.terminated).toBeGreaterThanOrEqual(1)
    expect(first.context.tools).toHaveLength(0)
    expect(first.context.guards).toHaveLength(0)
    expect(first.context.listeners.size).toBe(0)
    expect(first.context.providers).toHaveLength(0)
    expect(first.manager.disposed).toBe(true)
    expect(path.read()).toBe(`${firstDir};tools;system`)

    const replacement = await instance(join(root, 'replacement'), { cacheDir, pathBook })
    expect(
      path
        .read()
        .split(';')
        .filter((entry) => entry === firstDir),
    ).toHaveLength(1)
    await second.context.cleanup()
    expect(
      path
        .read()
        .split(';')
        .filter((entry) => entry === firstDir),
    ).toHaveLength(1)
    const replacementStatus = (await toolByName(replacement.context, 'gh_status').execute(
      {},
      runExec(signal, join(root, 'replacement'), 'gh_status', {}),
    )) as { executable: { path: string } }
    expect(replacementStatus.executable.path).toBe(first.managed)
    await replacement.context.cleanup()
    expect(path.read()).toBe('tools;system')
    expect(replacement.context.tools).toHaveLength(0)
    expect(second.context.tools).toHaveLength(0)
  })
})
