import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolExecution, ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it } from 'vitest'
import { filterForCommand, RtkOutputCompressor } from '../src/host/compress.js'
import type { ProcessOptions, ProcessResult } from '../src/host/process.js'

type ExecShape = Pick<ToolExecution, 'name' | 'arguments' | 'signal'>
type Run = (
  executable: string,
  args: readonly string[],
  options: ProcessOptions,
) => Promise<ProcessResult>

function execution(command: string, name = 'pwsh'): ExecShape {
  return {
    name,
    arguments: { command, description: 'run tests' },
    signal: new AbortController().signal,
  }
}

function resultFor(stdout: string, overrides: Record<string, unknown> = {}): ToolExecutionResult {
  const value = {
    kind: 'foreground',
    cwd: process.cwd(),
    exitCode: 0,
    signal: null,
    timedOut: false,
    aborted: false,
    timeoutMs: 120_000,
    stdout: { text: stdout, truncated: false },
    stderr: { text: '', truncated: false },
    ...overrides,
  }
  return { isError: false, value, content: [{ type: 'text', text: stdout }] }
}

function processResult(stdout: string, overrides: Partial<ProcessResult> = {}): ProcessResult {
  return {
    exitCode: 0,
    stdout: Buffer.from(stdout),
    stderr: Buffer.alloc(0),
    timedOut: false,
    overflowed: false,
    ...overrides,
  }
}

let spillDir: string | undefined
afterEach(async () => {
  if (spillDir !== undefined) await rm(spillDir, { recursive: true, force: true })
  spillDir = undefined
})

describe('RTK pipe filter selection', () => {
  it('maps explicit simple command families to built-in pipe filters', () => {
    expect(filterForCommand('git status --short')).toBe('git-status')
    expect(filterForCommand('pnpm exec vitest run')).toBe('vitest')
    expect(filterForCommand('npx tsc --noEmit')).toBe('tsc')
    expect(filterForCommand('python -m pytest -q')).toBe('pytest')
    expect(filterForCommand('cargo test --lib')).toBe('cargo-test')
    expect(filterForCommand('go test ./...')).toBe('go-test')
    expect(filterForCommand('ruff check .')).toBe('ruff-check')
    expect(filterForCommand('Get-ChildItem | Format-Table')).toBeUndefined()
    expect(filterForCommand('git status; git diff')).toBeUndefined()
  })
})

describe('RTK output compression', () => {
  it('compresses clean successful stdout and keeps a recoverable original', async () => {
    spillDir = await mkdtemp(join(tmpdir(), 'dsh-rtk-output-'))
    const stdout = 'test output line\n'.repeat(200)
    const calls: { executable: string; args: readonly string[]; options: ProcessOptions }[] = []
    const run: Run = async (executable, args, options) => {
      calls.push({ executable, args, options })
      return processResult('short summary\n')
    }
    const compressor = new RtkOutputCompressor({ executable: () => '/managed/rtk', spillDir, run })
    const exec = execution('pnpm exec vitest run')
    const result = resultFor(stdout)

    const compressed = await compressor.compress(exec, result, stdout, exec.signal)
    expect(compressed).toContain('short summary')
    expect(compressed).toContain('[rtk compressed output; original: ')
    expect(compressed).not.toContain(stdout)
    expect(calls).toHaveLength(1)
    expect(calls[0]?.executable).toBe('/managed/rtk')
    expect(calls[0]?.args).toEqual(['pipe', '--filter', 'vitest'])
    expect(calls[0]?.options.input).toBe(stdout)
    expect(calls[0]?.options.env).toMatchObject({ RTK_TELEMETRY_DISABLED: '1' })

    const path = /\[rtk compressed output; original: (.+)\]$/u.exec(compressed ?? '')?.[1]
    expect(path).toBeDefined()
    expect(await readFile(path ?? '', 'utf8')).toBe(stdout)
  })

  it('uses content auto-detection for compound commands', async () => {
    spillDir = await mkdtemp(join(tmpdir(), 'dsh-rtk-output-'))
    const stdout = 'build log line\n'.repeat(100)
    let args: readonly string[] = []
    const run: Run = async (_executable, received) => {
      args = received
      return processResult('build ok\n')
    }
    const compressor = new RtkOutputCompressor({ executable: () => '/managed/rtk', spillDir, run })
    const exec = execution('pnpm build && pnpm test')
    const compressed = await compressor.compress(exec, resultFor(stdout), stdout, exec.signal)
    expect(args).toEqual(['pipe'])
    expect(compressed).toBeDefined()
  })

  it('leaves non-zero exits, stderr, truncation and non-foreground values untouched', async () => {
    spillDir = await mkdtemp(join(tmpdir(), 'dsh-rtk-output-'))
    let calls = 0
    const run: Run = async () => {
      calls++
      return processResult('short\n')
    }
    const compressor = new RtkOutputCompressor({ executable: () => '/managed/rtk', spillDir, run })
    const stdout = 'error detail\n'.repeat(200)
    const cases: { result: ToolExecutionResult; text: string; command?: string }[] = [
      { result: resultFor(stdout, { exitCode: 1 }), text: stdout },
      {
        result: resultFor(stdout, { stderr: { text: 'warning', truncated: false } }),
        text: stdout,
      },
      { result: resultFor(stdout, { stdout: { text: stdout, truncated: true } }), text: stdout },
      { result: resultFor(stdout, { timedOut: true }), text: stdout },
      { result: resultFor(stdout, { sandbox: { denied: true } }), text: stdout },
      { result: resultFor(stdout, { kind: 'background' }), text: stdout },
      { result: resultFor(stdout), text: `${stdout}changed by another listener` },
      { result: resultFor(stdout), text: stdout, command: 'rtk git status' },
      {
        result: {
          isError: true,
          error: { message: 'failed' },
          content: [{ type: 'text', text: stdout }],
        },
        text: stdout,
      },
    ]
    for (const item of cases) {
      const exec = execution(item.command ?? 'git status')
      expect(await compressor.compress(exec, item.result, item.text, exec.signal)).toBeUndefined()
    }
    expect(calls).toBe(0)
  })

  it('falls back without touching output when RTK fails, times out or does not save bytes', async () => {
    spillDir = await mkdtemp(join(tmpdir(), 'dsh-rtk-output-'))
    const stdout = 'original log line\n'.repeat(200)
    const failures: ProcessResult[] = [
      processResult('', { exitCode: 1 }),
      processResult('short\n', { timedOut: true, error: new Error('timeout') }),
      processResult('', { exitCode: null, error: new Error('spawn failed') }),
      processResult('short\n', { overflowed: true, error: new Error('overflow') }),
      processResult(stdout),
      processResult('x'.repeat(stdout.length + 10)),
    ]
    for (const failure of failures) {
      const compressor = new RtkOutputCompressor({
        executable: () => '/managed/rtk',
        spillDir,
        run: async () => failure,
      })
      const exec = execution('git diff')
      const result = resultFor(stdout)
      expect(await compressor.compress(exec, result, stdout, exec.signal)).toBeUndefined()
    }
  })

  it('skips compression when no managed runtime is ready or the call is aborted', async () => {
    spillDir = await mkdtemp(join(tmpdir(), 'dsh-rtk-output-'))
    const stdout = 'original log line\n'.repeat(200)
    let calls = 0
    const run: Run = async () => {
      calls++
      return processResult('short\n')
    }
    const missing = new RtkOutputCompressor({ executable: () => undefined, spillDir, run })
    const exec = execution('git diff')
    expect(await missing.compress(exec, resultFor(stdout), stdout, exec.signal)).toBeUndefined()
    const ready = new RtkOutputCompressor({ executable: () => '/managed/rtk', spillDir, run })
    const controller = new AbortController()
    controller.abort()
    expect(await ready.compress(exec, resultFor(stdout), stdout, controller.signal)).toBeUndefined()
    expect(calls).toBe(0)
  })
})
