import { PassThrough } from 'node:stream'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import type { GhRunOutput } from '../src/host/types.js'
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

export function outputResult(overrides: Partial<GhRunOutput> = {}): GhRunOutput {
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
    executable: { path: '/bin/gh', version: '2.10.0', source: 'managed' },
    cwd: '/workspace',
    sandbox: { mode: 'unconfined', applied: false },
    ...overrides,
  }
}

export const ROOT_HELP = [
  'Work seamlessly with GitHub from the command line.',
  '',
  'CORE COMMANDS',
  '  pr:            Manage pull requests',
  '  repo:          Manage repositories',
  '  issue:         Manage issues',
  '  auth:          Authenticate gh',
  '',
  'ADDITIONAL COMMANDS',
  '  api:           Make an authenticated GitHub API request',
  '  alias:         Create command shortcuts',
  '  extension:     Manage gh extensions',
  '  secret:        Manage GitHub secrets',
  '  run:           View workflow runs',
  '  workflow:      Manage workflows',
  '',
  'ALIAS COMMANDS',
  '  co:            Alias for "pr checkout"',
  '',
  'EXTENSION COMMANDS',
  '  ext:           An external extension',
  '',
  'HELP TOPICS',
  '  accessibility: Learn about accessibility experiences',
  '  exit-codes:    Exit codes used by gh',
  '  formatting:    Formatting options for JSON data exported from gh',
  '',
].join('\n')

export const PR_HELP = [
  'Work with GitHub pull requests.',
  '',
  'GENERAL COMMANDS',
  '  create:        Create a pull request',
  '  list:          List pull requests in a repository',
  '  status:        Show status of relevant pull requests',
  '',
  'TARGETED COMMANDS',
  '  checkout:      Check out a pull request in git',
  '  view:          View a pull request',
  '',
].join('\n')
