import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { assertObjectJsonSchema, assertSupportedJsonSchema } from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it } from 'vitest'
import type { TodPluginConfig } from '../src/host/config.js'
import { apply } from '../src/host/index.js'
import { ProcessPathBook } from '../src/host/path.js'
import { TodRuntimeManager } from '../src/host/runtime.js'
import { ONEDEV_TOKEN_KEY, ONEDEV_TOKEN_PATH } from '../src/host/shared.js'
import { createTestContext, runExec, toolByName } from './context.js'
import { FakeSubprocess, PR_HELP, ROOT_HELP, type SpawnSpec } from './fakes.js'
import { waitFor } from './helpers.js'

const tempDirs: string[] = []

afterEach(async () => {
  for (const directory of tempDirs.splice(0)) {
    if (directory.startsWith(tmpdir())) await rm(directory, { recursive: true, force: true })
  }
})

async function workspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-tod-index-'))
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
  if (args[0] === 'config' && args[1] === 'get') {
    control.stdout.write(
      'server-url=https://onedev.example.com\naccess-token=tod_***************wxyz\ntrust-certs-file=\n',
    )
    control.stderr.write('# config file: /opt/tod-owner/config\n')
    control.finish({ exitCode: 0, signal: null })
    return
  }
  if (args[0] === 'get-login-name') {
    control.stdout.write('alice\n')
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
  if (args[0] === 'pr' && args[1] === 'add-comment') {
    control.stdout.write('commented')
    control.finish({ exitCode: 0, signal: null })
    return
  }
  if (args[0] === 'pr' && args[1] === 'get') {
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
    config?: TodPluginConfig
    subprocess?: FakeSubprocess
    pathBook?: ProcessPathBook
    cacheDir?: string
    services?: Record<string, unknown>
    entry?: unknown
  } = {},
) {
  mkdirSync(root, { recursive: true })
  const cacheDir = options.cacheDir ?? join(root, 'cache')
  const versionDir = join(cacheDir, 'versions', '4.6.1')
  mkdirSync(versionDir, { recursive: true })
  const managed = join(versionDir, 'tod.exe')
  writeFileSync(managed, 'binary-4.6.1')
  const fetchCalls: string[] = []
  const manager = new TodRuntimeManager({
    cacheDir,
    platform: 'win32',
    arch: 'x64',
    probe: async (executable, version) => executable === managed && version === '4.6.1',
    fetch: (async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      fetchCalls.push(url)
      if (url === 'https://code.onedev.io/~api/repositories/1076/tags')
        return new Response(JSON.stringify(['v4.6.1', 'v4.5.0']), {
          status: 200,
          headers: { 'content-type': 'application/json' },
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
    ...options.services,
  })
  if (options.entry !== undefined) {
    ;(context.ctx as unknown as { fiber?: unknown }).fiber = { entry: options.entry }
  }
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
    } as unknown as TodPluginConfig,
    {
      manager,
      platform: 'win32',
      probeVersion: async (executable) => (executable === managed ? '4.6.1' : undefined),
      ...(pathBook === undefined ? {} : { pathBook }),
      pathBook: pathBook ?? new ProcessPathBook(path?.env),
      pathValue: () => join(root, 'no-system'),
      now: () => Date.parse('2026-12-27T10:00:00.000Z'),
      random: () => 0.5,
    },
  )
  return { context, subprocess, manager, managed, cacheDir, fetchCalls, path, pathBook }
}

describe('onedev-cli Host plugin wiring', () => {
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
      'tod_help',
      'tod_run',
      'tod_status',
    ])
    expect(context.guards).toHaveLength(1)
    for (const tool of context.tools) {
      expect(tool.guidance?.section).toBe('dsh-studio:onedev-cli')
      expect(tool.guidance?.order).toBe('TOOL_BASH')
      expect(tool.guidance?.text).toContain('tod_status')
      expect(tool.guidance?.text).toContain('tod_run')
    }
    expect(context.providers).toHaveLength(1)
    const provider = context.providers[0] as unknown as {
      name: string
      list(): Promise<Array<{ name: string }>>
      get(candidate: unknown, options: unknown): Promise<{ content: string } | undefined>
    }
    expect(provider?.name).toBe('dsh-studio-onedev-cli')
    const candidates = await provider.list()
    expect(candidates.map((candidate) => candidate.name)).toEqual(['onedev-cli'])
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

  it('runs status, help and tod_run through the selected managed executable', async () => {
    const root = await workspace()
    const { context, subprocess, managed } = await instance(root)
    const signal = new AbortController().signal

    const statusTool = toolByName(context, 'tod_status')
    const status = (await statusTool.execute({}, runExec(signal, root, 'tod_status', {}))) as {
      executable: { path: string; version: string; source: string }
      authentication: {
        state: string
        login?: string
        serverUrl?: string
        tokenConfigured: boolean
      }
      loginRequired: boolean
      runtime: { selected: unknown }
    }
    expect(status.executable).toEqual({ path: managed, version: '4.6.1', source: 'managed' })
    expect(status.authentication.state).toBe('authenticated')
    expect(status.authentication.login).toBe('alice')
    expect(status.authentication.serverUrl).toBe('https://onedev.example.com')
    expect(status.authentication.tokenConfigured).toBe(true)
    expect(status.loginRequired).toBe(false)
    expect(status.runtime.selected).toBeDefined()
    expect(JSON.stringify(status)).not.toContain('wxyz')
    expect(JSON.stringify(status)).not.toContain('access-token')

    const helpTool = toolByName(context, 'tod_help')
    const help = (await helpTool.execute(
      { command: ['pr', 'get'] },
      runExec(signal, root, 'tod_help', { command: ['pr', 'get'] }),
    )) as { text: string; totalBytes: number }
    expect(help.text).toBe('pr get help')
    expect(help.totalBytes).toBe(Buffer.byteLength('pr get help'))

    const runTool = toolByName(context, 'tod_run')
    const run = (await runTool.execute(
      { argv: ['pr', 'get', '1'] },
      runExec(signal, root, 'tod_run', {}),
    )) as { exitCode: number; stdout: string; sandbox: { mode: string; applied: boolean } }
    expect(run.exitCode).toBe(0)
    expect(run.stdout).toBe('{"title":"T"}')
    expect(run.sandbox).toEqual({ mode: 'unconfined', applied: false })
    const spawned = subprocess.specs.find(
      (spec) => spec.argv[1] === 'pr' && spec.argv[2] === 'get' && spec.argv[3] === '1',
    )
    expect(spawned?.argv[0]).toBe(managed)
    expect(spawned?.env?.ONEDEV_SERVER_URL).toBeUndefined()
    expect(spawned?.env?.ONEDEV_ACCESS_TOKEN).toBeUndefined()
    expect(spawned?.env?.ONEDEV_TRUST_CERTS_FILE).toBeUndefined()
    expect(spawned?.env?.PAGER).toBe('cat')
    expect(spawned?.env?.XDG_CONFIG_HOME).toBe(join(homedir(), '.config'))

    const comment = (await runTool.execute(
      { argv: ['pr', 'add-comment', '1', '--file', 'note.md'] },
      runExec(signal, root, 'tod_run', {}),
    )) as { stdout: string }
    expect(comment.stdout).toBe('commented')
    await context.cleanup()
  })

  it('blocks configuration and external-download argv at the tool boundary under allow', async () => {
    const root = await workspace()
    const { context } = await instance(root)
    const runTool = toolByName(context, 'tod_run')
    for (const argv of [
      ['config', 'get'],
      ['config', 'set', 'access-token', 'value'],
      ['download', 'https://evil.example/x', 'out'],
      ['download', '//evil.example/x', 'out'],
    ]) {
      await expect(
        runTool.execute({ argv }, runExec(new AbortController().signal, root, 'tod_run', { argv })),
      ).rejects.toMatchObject({ code: 'TOD_BLOCKED' })
    }
    await context.cleanup()
  })

  it('rejects leading global flags and pre-subcommand flags before tod_run dispatch under allow', async () => {
    const root = await workspace()
    const { context, subprocess } = await instance(root)
    const runTool = toolByName(context, 'tod_run')
    for (const argv of [
      ['--help', 'config', 'get', '--help=false'],
      ['--help', 'issue', 'create', 'Title', '--help=false'],
      ['issue', '--project', 'demo', 'list'],
      ['stack', '--working-dir', '.', 'list'],
    ]) {
      await expect(
        runTool.execute({ argv }, runExec(new AbortController().signal, root, 'tod_run', { argv })),
      ).rejects.toThrow('not accepted by tod_run')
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

    const overridePath = join(root, 'override-tod.exe')
    writeFileSync(overridePath, 'override')
    const overrideBook = pathEnvironment()
    const overrideRoot = join(root, 'c')
    const overrideContext = createTestContext({
      subprocess: new FakeSubprocess(defaultScript),
      workingDirectory: { get: () => overrideRoot },
    })
    const overrideManager = new TodRuntimeManager({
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

  it('applies live volatile authentication settings without restarting tools or runtime', async () => {
    const root = await workspace()
    let serverUrl = 'https://first.example.com'
    let accessToken = 'first-saved-token'
    let trustCertsFile = '/certs/first.pem'
    const read = <T>(get: () => T) => ({ get })
    const first = await instance(root, {
      config: {
        serverUrl: read(() => serverUrl),
        accessToken: read(() => accessToken),
        trustCertsFile: read(() => trustCertsFile),
      } as unknown as TodPluginConfig,
    })
    const toolsBefore = [...first.context.tools]
    const pathBefore = first.path?.read()
    const managedBefore = first.manager.current
    const fetchBefore = first.fetchCalls.length
    const signal = new AbortController().signal
    const statusTool = toolByName(first.context, 'tod_status')
    type Status = {
      authentication: {
        state: string
        login?: string
        serverUrl?: string
        tokenConfigured: boolean
        credentialStorage: string
        message: string
      }
    }
    const status = (await statusTool.execute({}, runExec(signal, root, 'tod_status', {}))) as Status
    expect(status.authentication).toMatchObject({
      state: 'authenticated',
      login: 'alice',
      serverUrl: 'https://first.example.com',
      tokenConfigured: true,
      credentialStorage: 'plugin-settings',
    })
    expect(status.authentication.message).toContain('machine-local profile settings')
    expect(JSON.stringify(status)).not.toContain(accessToken)
    const configSpec = first.subprocess.specs.find(
      (spec) => spec.argv[1] === 'config' && spec.argv[2] === 'get',
    )
    expect(configSpec?.env).toMatchObject({
      ONEDEV_SERVER_URL: 'https://first.example.com',
      ONEDEV_ACCESS_TOKEN: 'first-saved-token',
      ONEDEV_TRUST_CERTS_FILE: '/certs/first.pem',
      XDG_CONFIG_HOME: join(homedir(), '.config'),
    })
    const loginSpec = first.subprocess.specs.find((spec) => spec.argv[1] === 'get-login-name')
    expect(loginSpec?.env?.ONEDEV_ACCESS_TOKEN).toBe('first-saved-token')

    await toolByName(first.context, 'tod_help').execute(
      { command: ['pr', 'get'] },
      runExec(signal, root, 'tod_help', { command: ['pr', 'get'] }),
    )
    const helpSpec = first.subprocess.specs.find(
      (spec) => spec.argv[1] === 'pr' && spec.argv[2] === 'get' && spec.argv.includes('--help'),
    )
    expect(helpSpec?.env?.ONEDEV_ACCESS_TOKEN).toBe('first-saved-token')
    await toolByName(first.context, 'tod_run').execute(
      { argv: ['pr', 'get', '1'] },
      runExec(signal, root, 'tod_run', { argv: ['pr', 'get', '1'] }),
    )
    const runSpec = first.subprocess.specs.find(
      (spec) => spec.argv[1] === 'pr' && spec.argv[2] === 'get' && spec.argv[3] === '1',
    )
    expect(runSpec?.env?.ONEDEV_SERVER_URL).toBe('https://first.example.com')
    expect(runSpec?.env?.ONEDEV_ACCESS_TOKEN).toBe('first-saved-token')
    expect(runSpec?.env?.ONEDEV_TRUST_CERTS_FILE).toBe('/certs/first.pem')

    serverUrl = 'https://second.example.com'
    accessToken = 'second-saved-token'
    trustCertsFile = '/certs/second.pem'
    const updated = (await statusTool.execute(
      {},
      runExec(signal, root, 'tod_status', {}),
    )) as Status
    expect(updated.authentication).toMatchObject({
      state: 'authenticated',
      serverUrl: 'https://second.example.com',
      credentialStorage: 'plugin-settings',
    })
    expect(JSON.stringify(updated)).not.toContain('second-saved-token')
    await toolByName(first.context, 'tod_run').execute(
      { argv: ['issue', 'list'] },
      runExec(signal, root, 'tod_run', { argv: ['issue', 'list'] }),
    )
    const updatedSpec = first.subprocess.specs.find(
      (spec) => spec.argv[1] === 'issue' && spec.argv[2] === 'list',
    )
    expect(updatedSpec?.env?.ONEDEV_SERVER_URL).toBe('https://second.example.com')
    expect(updatedSpec?.env?.ONEDEV_ACCESS_TOKEN).toBe('second-saved-token')
    expect(updatedSpec?.env?.ONEDEV_TRUST_CERTS_FILE).toBe('/certs/second.pem')
    expect(runSpec?.env?.ONEDEV_ACCESS_TOKEN).toBe('first-saved-token')

    expect(first.context.tools).toHaveLength(toolsBefore.length)
    for (let index = 0; index < toolsBefore.length; index++) {
      expect(first.context.tools[index]).toBe(toolsBefore[index])
    }
    expect(first.path?.read()).toBe(pathBefore)
    expect(first.manager.current).toBe(managedBefore)
    expect(first.fetchCalls).toHaveLength(fetchBefore)
    expect(first.context.providers).toHaveLength(1)
    await first.context.cleanup()
  })

  it('migrates a legacy token and registers the authenticated token route', async () => {
    const root = await workspace()
    let stored: { kind: 'api-key'; key?: string } | undefined
    const store = {
      async readRecord(key: string) {
        return key === ONEDEV_TOKEN_KEY ? stored : undefined
      },
      async describeRecord(key: string) {
        return { configured: key === ONEDEV_TOKEN_KEY && stored !== undefined, writable: true }
      },
      async modifyRecord(
        key: string,
        mutate: (current: { kind: 'api-key'; key?: string } | undefined) => Promise<unknown>,
      ) {
        if (key !== ONEDEV_TOKEN_KEY) return undefined
        const current = stored
        const next = (await mutate(current)) as { kind: 'api-key'; key?: string } | undefined
        if (next === undefined) return current
        stored = next
        return stored
      },
    }
    let config: Record<string, unknown> = {
      accessToken: 'legacy-token',
      serverUrl: 'https://onedev.example.com',
    }
    const editor = {
      async edit(
        _entry: unknown,
        change: (
          current: Record<string, unknown>,
          inherited: Record<string, unknown>,
        ) => Record<string, unknown>,
      ) {
        config = change(config, {})
      },
    }
    const routes: Array<{
      readonly kind?: string
      readonly path?: string
      readonly auth?: string
    }> = []
    const webServer = {
      register(route: { readonly kind?: string; readonly path?: string; readonly auth?: string }) {
        routes.push(route)
        return () => {
          const index = routes.indexOf(route)
          if (index >= 0) routes.splice(index, 1)
        }
      },
    }
    const first = await instance(root, {
      config: { accessToken: 'legacy-token', serverUrl: 'https://onedev.example.com' },
      services: { credentials: store, configEditor: editor, webServer },
      entry: {},
    })
    await waitFor(() => stored !== undefined && config.accessToken === undefined)
    expect(stored).toEqual({ kind: 'api-key', key: 'legacy-token' })
    expect(config).toEqual({ serverUrl: 'https://onedev.example.com' })
    expect(routes).toHaveLength(1)
    expect(routes[0]).toMatchObject({
      kind: 'exact',
      path: ONEDEV_TOKEN_PATH,
      auth: 'required',
    })
    await first.context.cleanup()
    expect(routes).toHaveLength(0)
  })

  it('reads and updates the shared DSH credentials token for status and child calls', async () => {
    const root = await workspace()
    let token = 'store-first-token'
    const store = {
      async readRecord(key: string) {
        return key === ONEDEV_TOKEN_KEY ? { kind: 'api-key' as const, key: token } : undefined
      },
      async describeRecord(key: string) {
        return { configured: key === ONEDEV_TOKEN_KEY, writable: true }
      },
      async modifyRecord(
        key: string,
        mutate: (
          current: { kind: 'api-key'; key?: string } | undefined,
        ) => Promise<{ kind: 'api-key'; key?: string } | undefined>,
      ) {
        if (key !== ONEDEV_TOKEN_KEY) return undefined
        const current = { kind: 'api-key' as const, key: token }
        const next = await mutate(current)
        if (next === undefined) return current
        token = next.key ?? ''
        return next
      },
    }
    const first = await instance(root, {
      config: { serverUrl: 'https://saved.example.com' },
      services: { credentials: store },
    })
    const signal = new AbortController().signal
    const statusTool = toolByName(first.context, 'tod_status')
    type Status = {
      authentication: {
        state: string
        serverUrl?: string
        tokenConfigured: boolean
        credentialStorage: string
        message: string
      }
    }
    const status = (await statusTool.execute({}, runExec(signal, root, 'tod_status', {}))) as Status
    expect(status.authentication).toMatchObject({
      state: 'authenticated',
      serverUrl: 'https://saved.example.com',
      tokenConfigured: true,
      credentialStorage: 'dsh-credentials',
    })
    expect(status.authentication.message).toContain('DSH credentials store')
    expect(JSON.stringify(status)).not.toContain(token)
    await toolByName(first.context, 'tod_run').execute(
      { argv: ['pr', 'get', '1'] },
      runExec(signal, root, 'tod_run', { argv: ['pr', 'get', '1'] }),
    )
    const firstSpec = first.subprocess.specs.find(
      (spec) => spec.argv[1] === 'pr' && spec.argv[2] === 'get' && spec.argv[3] === '1',
    )
    expect(firstSpec?.env?.ONEDEV_ACCESS_TOKEN).toBe('store-first-token')

    token = 'store-second-token'
    const updated = (await statusTool.execute(
      {},
      runExec(signal, root, 'tod_status', {}),
    )) as Status
    expect(updated.authentication).toMatchObject({
      state: 'authenticated',
      credentialStorage: 'dsh-credentials',
    })
    expect(JSON.stringify(updated)).not.toContain('store-second-token')
    await toolByName(first.context, 'tod_run').execute(
      { argv: ['issue', 'list'] },
      runExec(signal, root, 'tod_run', { argv: ['issue', 'list'] }),
    )
    const secondSpec = first.subprocess.specs.find(
      (spec) => spec.argv[1] === 'issue' && spec.argv[2] === 'list',
    )
    expect(secondSpec?.env?.ONEDEV_ACCESS_TOKEN).toBe('store-second-token')
    expect(firstSpec?.env?.ONEDEV_ACCESS_TOKEN).toBe('store-first-token')
    await first.context.cleanup()
  })

  it('keeps an in-flight child launch environment while later calls use saved updates', async () => {
    const root = await workspace()
    const held: Array<() => void> = []
    const holding = new FakeSubprocess((spec, control) => {
      const args = spec.argv.slice(1)
      if (args[0] === 'pr' && args[1] === 'get' && args[2] === 'hold') {
        held.push(() => {
          control.stdout.write('held')
          control.finish({ exitCode: 0, signal: null })
        })
        return
      }
      defaultScript(spec, control)
    })
    let serverUrl = 'https://first.example.com'
    let accessToken = 'first-token'
    const read = <T>(get: () => T) => ({ get })
    const { context, subprocess } = await instance(root, {
      subprocess: holding,
      config: {
        serverUrl: read(() => serverUrl),
        accessToken: read(() => accessToken),
      } as unknown as TodPluginConfig,
    })
    const signal = new AbortController().signal
    const pending = toolByName(context, 'tod_run').execute(
      { argv: ['pr', 'get', 'hold'] },
      runExec(signal, root, 'tod_run', { argv: ['pr', 'get', 'hold'] }),
    ) as Promise<{ stdout: string }>
    await waitFor(() => held.length === 1)
    const heldSpec = subprocess.specs.find((spec) => spec.argv.includes('hold'))
    expect(heldSpec?.env).toMatchObject({
      ONEDEV_SERVER_URL: 'https://first.example.com',
      ONEDEV_ACCESS_TOKEN: 'first-token',
    })

    serverUrl = 'https://second.example.com'
    accessToken = 'second-token'
    held[0]?.()
    expect((await pending).stdout).toBe('held')
    await toolByName(context, 'tod_run').execute(
      { argv: ['pr', 'get', 'next'] },
      runExec(signal, root, 'tod_run', { argv: ['pr', 'get', 'next'] }),
    )
    const nextSpec = subprocess.specs.find((spec) => spec.argv.at(-1) === 'next')
    expect(nextSpec?.env).toMatchObject({
      ONEDEV_SERVER_URL: 'https://second.example.com',
      ONEDEV_ACCESS_TOKEN: 'second-token',
    })
    expect(heldSpec?.env?.ONEDEV_SERVER_URL).toBe('https://first.example.com')
    expect(heldSpec?.env?.ONEDEV_ACCESS_TOKEN).toBe('first-token')
    await context.cleanup()
  })

  it('keeps saved credentials isolated between instances sharing a runtime cache', async () => {
    const root = await workspace()
    const cacheDir = join(root, 'shared-cache')
    const first = await instance(join(root, 'first'), {
      cacheDir,
      config: {
        serverUrl: 'https://first.example.com',
        accessToken: 'first-token',
      },
    })
    const second = await instance(join(root, 'second'), {
      cacheDir,
      config: {
        serverUrl: 'https://second.example.com',
        accessToken: 'second-token',
      },
    })
    const signal = new AbortController().signal
    for (const [current, dir] of [
      [first, 'first'],
      [second, 'second'],
    ] as const) {
      await toolByName(current.context, 'tod_run').execute(
        { argv: ['pr', 'get', '1'] },
        runExec(signal, join(root, dir), 'tod_run', { argv: ['pr', 'get', '1'] }),
      )
    }
    const firstSpec = first.subprocess.specs.find(
      (spec) => spec.argv[1] === 'pr' && spec.argv[2] === 'get' && spec.argv[3] === '1',
    )
    const secondSpec = second.subprocess.specs.find(
      (spec) => spec.argv[1] === 'pr' && spec.argv[2] === 'get' && spec.argv[3] === '1',
    )
    expect(firstSpec?.env?.ONEDEV_SERVER_URL).toBe('https://first.example.com')
    expect(firstSpec?.env?.ONEDEV_ACCESS_TOKEN).toBe('first-token')
    expect(secondSpec?.env?.ONEDEV_SERVER_URL).toBe('https://second.example.com')
    expect(secondSpec?.env?.ONEDEV_ACCESS_TOKEN).toBe('second-token')
    await first.context.cleanup()
    await second.context.cleanup()
  })

  it('supports concurrent calls, cancellation, replacement and shared ownership without leaks', async () => {
    const root = await workspace()
    const cacheDir = join(root, 'shared-cache')
    const path = pathEnvironment()
    const pathBook = new ProcessPathBook(path.env)
    const hanging = new FakeSubprocess((spec, control) => {
      const args = spec.argv.slice(1)
      if (args[0] === 'pr' && args[1] === 'get' && args[2] === 'hang') return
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
      toolByName(first.context, 'tod_status').execute(
        {},
        runExec(signal, join(root, 'first'), 'tod_status', {}),
      ),
      toolByName(second.context, 'tod_help').execute(
        { command: ['pr', 'get'] },
        runExec(signal, join(root, 'second'), 'tod_help', { command: ['pr', 'get'] }),
      ),
      toolByName(first.context, 'tod_run').execute(
        { argv: ['pr', 'get', '1'] },
        runExec(signal, join(root, 'first'), 'tod_run', { argv: ['pr', 'get', '1'] }),
      ),
    ])
    expect(refreshA).toBe(first.managed)
    expect(refreshB).toBe(first.managed)
    expect(first.fetchCalls).toHaveLength(1)
    expect((status as { executable: { path: string } }).executable.path).toBe(first.managed)
    expect((help as { text: string }).text).toBe('pr get help')
    expect((run as { stdout: string }).stdout).toBe('{"title":"T"}')

    const pending = toolByName(first.context, 'tod_run').execute(
      { argv: ['pr', 'get', 'hang'] },
      runExec(new AbortController().signal, join(root, 'first'), 'tod_run', {}),
    ) as Promise<{ cancelled: boolean }>
    await waitFor(() =>
      hanging.specs.some(
        (spec) => spec.argv[1] === 'pr' && spec.argv[2] === 'get' && spec.argv[3] === 'hang',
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
    const replacementStatus = (await toolByName(replacement.context, 'tod_status').execute(
      {},
      runExec(signal, join(root, 'replacement'), 'tod_status', {}),
    )) as { executable: { path: string } }
    expect(replacementStatus.executable.path).toBe(first.managed)
    await replacement.context.cleanup()
    expect(path.read()).toBe('tools;system')
    expect(replacement.context.tools).toHaveLength(0)
    expect(second.context.tools).toHaveLength(0)
  })

  it('binds the pull request a successful tod_run command reports', async () => {
    const root = await workspace()
    const tracks: Array<{ session: unknown; url: string }> = []
    const subprocess = new FakeSubprocess((spec, control) => {
      const args = spec.argv.slice(1)
      if (args[0] === 'pr' && args[1] === 'get') {
        control.stdout.write(
          JSON.stringify({
            description: 'See https://onedev.example.com/Group/Other/~pulls/8',
            link: 'https://onedev.example.com/Group/Project/~pulls/7',
          }),
        )
        control.finish({ exitCode: 0, signal: null })
        return
      }
      control.stdout.write('ok')
      control.finish({ exitCode: 0, signal: null })
    })
    const { context } = await instance(root, {
      subprocess,
      services: {
        forgeSession: {
          registerCommands: () => () => {},
          track: (session: unknown, url: string) => {
            tracks.push({ session, url })
          },
        },
      },
    })
    const signal = new AbortController().signal
    const exec = runExec(signal, root, 'tod_run', { argv: ['pr', 'get', 'Group/Project#7'] })
    await toolByName(context, 'tod_run').execute({ argv: ['pr', 'get', 'Group/Project#7'] }, exec)
    expect(tracks).toEqual([
      {
        session: (exec as unknown as { agent: { session: unknown } }).agent.session,
        url: 'https://onedev.example.com/Group/Project/~pulls/7',
      },
    ])
    await context.cleanup()
  })
})
