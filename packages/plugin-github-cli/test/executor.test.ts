import { mkdirSync } from 'node:fs'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it } from 'vitest'
import { type ResolvedGhConfig, resolveGhConfig } from '../src/host/config.js'
import type {
  GhExecutorOptions,
  SandboxPolicyServiceLike,
  SandboxServiceLike,
  WorkingDirectoryServiceLike,
} from '../src/host/executor.js'
import { GhExecutor } from '../src/host/executor.js'
import type { ExecutableInfo } from '../src/host/types.js'
import { FakeSubprocess, fakeExec, type SpawnControl, type SpawnSpec } from './fakes.js'
import { deferred, waitFor } from './helpers.js'

const tempDirs: string[] = []
const executable: ExecutableInfo = { path: '/bin/gh', version: '2.10.0', source: 'managed' }

afterEach(async () => {
  for (const directory of tempDirs.splice(0)) {
    if (directory.startsWith(tmpdir())) await rm(directory, { recursive: true, force: true })
  }
})

async function workspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-gh-exec-'))
  tempDirs.push(directory)
  return directory
}

function configuration(overrides: Partial<ResolvedGhConfig> = {}): ResolvedGhConfig {
  return { ...resolveGhConfig(), ...overrides }
}

function setup(
  cwd: string,
  script: (spec: SpawnSpec, control: SpawnControl) => void | Promise<void>,
  overrides: Partial<GhExecutorOptions> = {},
  config: ResolvedGhConfig = configuration(),
) {
  const subprocess = new FakeSubprocess(script)
  const lifecycle = new AbortController()
  const workingDirectory: WorkingDirectoryServiceLike = { get: () => cwd }
  const executor = new GhExecutor({
    config,
    lifecycleSignal: lifecycle.signal,
    subprocess: () => subprocess,
    workingDirectory: () => workingDirectory,
    ...overrides,
  })
  return { executor, subprocess, lifecycle, config }
}

describe('gh process execution', () => {
  it('runs exact argv without a shell, resolves relative cwd, and controls context env', async () => {
    const root = await workspace()
    const sub = join(root, 'sub')
    mkdirSync(sub)
    const { executor, subprocess } = setup(root, (_spec, control) => {
      control.stdout.write('ok')
      control.finish({ exitCode: 0, signal: null })
    })
    const result = await executor.execute(
      fakeExec(new AbortController().signal, root),
      executable,
      ['api', 'repos/o/r', '-f', 'body=hello world; $x', '--input', 'file with spaces.json'],
      { cwd: 'sub', hostname: 'ghe.example', repo: 'owner/name' },
    )
    expect(subprocess.specs).toHaveLength(1)
    const spec = subprocess.specs[0]
    expect(spec?.argv).toEqual([
      executable.path,
      'api',
      'repos/o/r',
      '-f',
      'body=hello world; $x',
      '--input',
      'file with spaces.json',
    ])
    expect(spec?.cwd).toBe(await realpath(sub))
    expect(spec?.env?.GH_TOKEN).toBeUndefined()
    expect(spec?.env?.GITHUB_TOKEN).toBeUndefined()
    expect(spec?.env?.GH_PROMPT_DISABLED).toBe('1')
    expect(spec?.env?.GH_PAGER).toBe('cat')
    expect(spec?.env?.GH_HOST).toBe('ghe.example')
    expect(spec?.env?.GH_REPO).toBe('owner/name')
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toBe('ok')
    expect(result.sandbox).toEqual({ mode: 'unconfined', applied: false })
    expect(result.executable).toEqual(executable)
    expect(result.cwd).toBe(await realpath(sub))
    expect(subprocess.active).toBe(0)
  })

  it('confines argv through the DSH sandbox and fails closed without a provider', async () => {
    const root = await workspace()
    const confinedPolicies: unknown[] = []
    const confinementRequests: string[][] = []
    const resolveRequests: unknown[] = []
    const policy = {
      mode: 'read-only',
      workspaceRoot: root,
    }
    const sandbox: SandboxServiceLike = {
      async confine(argv, policyValue, signal) {
        void signal
        confinementRequests.push([...argv])
        confinedPolicies.push(policyValue)
        return { argv: ['sandbox-runner', ...argv], enforcement: 'full' }
      },
    }
    const policyService: SandboxPolicyServiceLike = {
      resolve(request) {
        resolveRequests.push(request)
        return policy
      },
    }
    const parent = Symbol('parent')
    const { executor, subprocess } = setup(
      root,
      (_spec, control) => {
        control.finish({ exitCode: 0, signal: null })
      },
      { sandboxPolicy: () => policyService, sandbox: () => sandbox },
    )
    const result = await executor.execute(
      fakeExec(new AbortController().signal, root, parent),
      executable,
      ['pr', 'view', '1'],
    )
    expect(resolveRequests[0]).toMatchObject({ parent })
    expect(confinementRequests[0]).toEqual([executable.path, 'pr', 'view', '1'])
    expect(confinedPolicies[0]).toEqual(policy)
    expect(subprocess.specs[0]?.argv[0]).toBe('sandbox-runner')
    expect(result.sandbox).toEqual({ mode: 'read-only', enforcement: 'full', applied: true })
    const fileResult = await executor.execute(
      fakeExec(new AbortController().signal, root),
      executable,
      ['api', 'repos/o/r', '--input', 'payload.json', '-F', 'value=@local.txt'],
    )
    expect(confinementRequests[1]).toEqual([
      executable.path,
      'api',
      'repos/o/r',
      '--input',
      'payload.json',
      '-F',
      'value=@local.txt',
    ])
    expect(fileResult.sandbox.applied).toBe(true)

    const unavailable = setup(
      root,
      (_spec, control) => {
        control.finish({ exitCode: 0, signal: null })
      },
      { sandboxPolicy: () => policyService },
    )
    await expect(
      unavailable.executor.execute(fakeExec(new AbortController().signal, root), executable, [
        'pr',
        'view',
        '1',
      ]),
    ).rejects.toMatchObject({ code: 'GH_CONFINEMENT_UNAVAILABLE' })
    expect(unavailable.subprocess.specs).toHaveLength(0)

    let bypassed = false
    const unrestricted = setup(
      root,
      (_spec, control) => {
        control.finish({ exitCode: 0, signal: null })
      },
      {
        sandboxPolicy: () => ({
          resolve: () => ({ mode: 'danger-full-access', workspaceRoot: root }),
        }),
        sandbox: () => ({
          async confine() {
            bypassed = true
            throw new Error('unexpected')
          },
        }),
      },
    )
    const full = await unrestricted.executor.execute(
      fakeExec(new AbortController().signal, root),
      executable,
      ['pr', 'view', '1'],
    )
    expect(bypassed).toBe(false)
    expect(full.sandbox).toEqual({ mode: 'danger-full-access', applied: false })
  })

  it('keeps a head prefix within the combined budget and reports observed byte counts', async () => {
    const root = await workspace()
    const config = configuration({ maxOutputBytes: 64 })
    const { executor, subprocess } = setup(
      root,
      (_spec, control) => {
        control.stdout.write('a'.repeat(200))
        control.stderr.write('b'.repeat(100))
        control.finish({ exitCode: 2, signal: null })
      },
      {},
      config,
    )
    const result = await executor.execute(
      fakeExec(new AbortController().signal, root),
      executable,
      ['pr', 'view', '1'],
    )
    expect(result.exitCode).toBe(2)
    expect(result.stdout).toBe('a'.repeat(64))
    expect(result.stderr).toBe('')
    expect(result.stdoutBytes).toBe(200)
    expect(result.stderrBytes).toBe(100)
    expect(result.stdoutReturnedBytes).toBe(64)
    expect(result.stderrReturnedBytes).toBe(0)
    expect(result.stdoutTruncated).toBe(true)
    expect(result.stderrTruncated).toBe(true)
    expect(subprocess.terminated).toBe(0)
  })

  it('drains output beyond the hard cap without killing the command', async () => {
    const root = await workspace()
    const { executor, subprocess } = setup(root, (_spec, control) => {
      control.stdout.write('x'.repeat(300_000))
      control.finish({ exitCode: 0, signal: null })
    })
    const result = await executor.execute(
      fakeExec(new AbortController().signal, root),
      executable,
      ['pr', 'view', '1'],
      { maxOutputBytes: 262_144 },
    )
    expect(result.stdoutBytes).toBe(300_000)
    expect(result.stdout.length).toBe(262_144)
    expect(result.stdoutTruncated).toBe(true)
    expect(subprocess.terminated).toBe(0)
  })

  it('redacts credential shapes from returned stdout and stderr', async () => {
    const root = await workspace()
    const { executor } = setup(root, (_spec, control) => {
      control.stdout.write('token ghp_abcdefghijklmnopqrstuvwxyz0123456789')
      control.stderr.write('Authorization: token ghp_abcdefghijklmnopqrstuvwxyz0123456789')
      control.finish({ exitCode: 0, signal: null })
    })
    const result = await executor.execute(
      fakeExec(new AbortController().signal, root),
      executable,
      ['pr', 'view', '1'],
    )
    expect(result.stdout).toContain('[redacted]')
    expect(result.stderr).toContain('[redacted]')
    expect(result.stdout).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789')
    expect(result.stderr).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789')
  })

  it('enforces its own deadline and reports timeout without retrying', async () => {
    const root = await workspace()
    const { executor, subprocess } = setup(root, () => undefined)
    const result = await executor.execute(
      fakeExec(new AbortController().signal, root),
      executable,
      ['pr', 'view', '1'],
      { timeoutMs: 25 },
    )
    expect(result.timedOut).toBe(true)
    expect(result.cancelled).toBe(false)
    expect(result.exitCode).toBeNull()
    expect(subprocess.terminated).toBeGreaterThanOrEqual(1)
    expect(subprocess.specs).toHaveLength(1)
  })

  it('propagates caller cancellation and aborts an in-flight child', async () => {
    const root = await workspace()
    const { executor, subprocess } = setup(root, () => undefined)
    const controller = new AbortController()
    const pending = executor.execute(
      fakeExec(controller.signal, root),
      executable,
      ['pr', 'view', '1'],
      { timeoutMs: 5000 },
    )
    await waitFor(() => subprocess.specs.length === 1)
    controller.abort(new Error('cancel test'))
    const result = await pending
    expect(result.cancelled).toBe(true)
    expect(result.timedOut).toBe(false)
    expect(subprocess.terminated).toBeGreaterThanOrEqual(1)
  })

  it('rejects an already-aborted call, missing subprocess, and missing workspace', async () => {
    const root = await workspace()
    const aborted = new AbortController()
    aborted.abort()
    const withProcess = setup(root, () => undefined)
    await expect(
      withProcess.executor.execute(fakeExec(aborted.signal, root), executable, ['pr', 'view', '1']),
    ).rejects.toMatchObject({ name: 'AbortError' })

    const withoutProcess = setup(root, () => undefined, { subprocess: () => undefined })
    await expect(
      withoutProcess.executor.execute(fakeExec(new AbortController().signal, root), executable, [
        'pr',
        'view',
        '1',
      ]),
    ).rejects.toMatchObject({ code: 'GH_RUNTIME' })

    const noSession = { signal: new AbortController().signal } as unknown as ToolExecution
    await expect(
      withProcess.executor.execute(noSession, executable, ['pr', 'view', '1']),
    ).rejects.toMatchObject({ code: 'GH_INVALID_ARGUMENT' })
  })

  it('aborts an in-flight child when the plugin lifecycle is disposed', async () => {
    const root = await workspace()
    const started = deferred<void>()
    const { executor, subprocess, lifecycle } = setup(root, () => {
      started.resolve()
      return undefined
    })
    const pending = executor.execute(
      fakeExec(new AbortController().signal, root),
      executable,
      ['pr', 'view', '1'],
      { timeoutMs: 5000 },
    )
    await started.promise
    lifecycle.abort(new Error('dispose'))
    const result = await pending
    expect(result.cancelled).toBe(true)
    expect(subprocess.terminated).toBeGreaterThanOrEqual(1)
  })
})
