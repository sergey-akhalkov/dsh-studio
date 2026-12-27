import { PassThrough } from 'node:stream'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import type { TodRunOutput } from '../src/host/types.js'
import { deferred } from './helpers.js'

export interface SpawnSpec {
  argv: readonly string[]
  cwd: string
  stdio: { stdin: 'ignore'; stdout: 'pipe'; stderr: 'pipe' }
  graceMs: number
  signal?: AbortSignal
  env?: NodeJS.ProcessEnv
}

export interface SpawnControl {
  stdout: PassThrough
  stderr: PassThrough
  finish: (outcome: { exitCode: number | null; signal: string | null }) => void
}

export class FakeSubprocess {
  readonly specs: SpawnSpec[] = []
  terminated = 0
  active = 0
  readonly #script: (spec: SpawnSpec, control: SpawnControl) => void | Promise<void>

  constructor(script: (spec: SpawnSpec, control: SpawnControl) => void | Promise<void>) {
    this.#script = script
  }

  spawn(spec: SpawnSpec): {
    stdout: PassThrough
    stderr: PassThrough
    done: Promise<{ exitCode: number | null; signal: string | null }>
    terminate(): void
    waitForExit(): Promise<boolean>
  } {
    this.specs.push(spec)
    this.active += 1
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const outcome = deferred<{ exitCode: number | null; signal: string | null }>()
    let finished = false
    const finish = (value: { exitCode: number | null; signal: string | null }): void => {
      if (finished) return
      finished = true
      this.active -= 1
      stdout.end()
      stderr.end()
      outcome.resolve(value)
    }
    const terminate = (): void => {
      this.terminated += 1
      finish({ exitCode: null, signal: null })
    }
    spec.signal?.addEventListener('abort', terminate, { once: true })
    if (spec.signal?.aborted) terminate()
    queueMicrotask(() => {
      void Promise.resolve(this.#script(spec, { stdout, stderr, finish })).catch(() => {
        finish({ exitCode: null, signal: null })
      })
    })
    return { stdout, stderr, done: outcome.promise, terminate, waitForExit: async () => true }
  }
}

export function fakeExec(signal: AbortSignal, cwd: string, parentToken?: symbol): ToolExecution {
  return {
    name: 'test',
    arguments: {},
    callId: 'call-1',
    rootCallId: 'call-1',
    signal,
    agent: { session: { id: 'session-1', header: { cwd } } },
    ...(parentToken === undefined ? {} : { parent: { token: parentToken, host: undefined } }),
  } as unknown as ToolExecution
}

export function outputResult(overrides: Partial<TodRunOutput> = {}): TodRunOutput {
  return {
    exitCode: 0,
    signal: null,
    stdout: '',
    stderr: '',
    stdoutBytes: 0,
    stderrBytes: 0,
    stdoutReturnedBytes: 0,
    stderrReturnedBytes: 0,
    stdoutTruncated: false,
    stderrTruncated: false,
    durationMs: 1,
    timedOut: false,
    cancelled: false,
    executable: { path: '/bin/tod', version: '4.6.1', source: 'managed' },
    cwd: '/workspace',
    sandbox: { mode: 'unconfined', applied: false },
    ...overrides,
  }
}

export const ROOT_HELP = [
  'TOD (TheOneDev) is a command line tool for OneDev 17.2.9+',
  '',
  'Usage:',
  '  tod [command]',
  '',
  'Available Commands:',
  '  build                          Interact with OneDev builds',
  '  config                         Manage the tod config file',
  '  download                       Download a resource (image, file, etc.) referenced in markdown',
  '  issue                          Interact with OneDev issues',
  '  pr                             Interact with OneDev pull requests',
  '  project                        Interact with OneDev projects',
  '  stack                          Manage local Git branch stacks',
  '  help                           Help about any command',
  '  version                        Print the tod version',
  '',
  'Aliases:',
  '  co:            Not a real command',
  '',
  'Flags:',
  '  -h, --help   help for tod',
  '',
].join('\n')

export const PR_HELP = [
  'Interact with OneDev pull requests',
  '',
  'Usage:',
  '  tod pr [command]',
  '',
  'Available Commands:',
  '  create                         Create a new pull request',
  '  get                            Get detail information of a single pull request',
  '  list                           Query pull requests in a project',
  '',
  'Flags:',
  '  -h, --help                 help for pr',
  '      --working-dir string   Working directory used to infer the OneDev project',
  '',
].join('\n')
