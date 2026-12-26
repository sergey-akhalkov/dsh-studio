import { randomUUID } from 'node:crypto'
import { mkdir, readdir, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ToolExecution, ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { type ProcessOptions, type ProcessResult, runProcess } from './process.js'

const SHELL_TOOLS = new Set(['bash', 'pwsh'])
const MIN_OUTPUT_BYTES = 512
const PIPE_TIMEOUT_MS = 5_000
const PIPE_OUTPUT_LIMIT = 4 * 1024 * 1024
const MAX_SPILL_FILES = 100
const CONTROL_OPERATOR = /[;\r\n|&<>`]|\$\(/u

interface ForegroundValue {
  kind?: unknown
  exitCode?: unknown
  signal?: unknown
  timedOut?: unknown
  aborted?: unknown
  stopped?: unknown
  stdout?: { text?: unknown; truncated?: unknown }
  stderr?: { text?: unknown; truncated?: unknown }
  sandbox?: { denied?: unknown }
}

function foregroundValue(value: unknown): ForegroundValue | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const candidate = value as ForegroundValue
  return candidate.kind === 'foreground' ? candidate : undefined
}

function commandOf(exec: Pick<ToolExecution, 'arguments'>): string | undefined {
  if (typeof exec.arguments !== 'object' || exec.arguments === null) return undefined
  const command = (exec.arguments as { command?: unknown }).command
  return typeof command === 'string' ? command : undefined
}

function commandWord(token: string): string {
  return (
    token
      .replaceAll('\\', '/')
      .split('/')
      .at(-1)
      ?.toLowerCase()
      .replace(/\.(?:exe|cmd|bat)$/u, '') ?? ''
  )
}

/**
 * Choose a known RTK pipe filter from the command's leading tokens. This only
 * selects an output filter; the command has already run natively. Compound
 * commands fall back to RTK's content-based auto-detection.
 */
export function filterForCommand(command: string): string | undefined {
  const trimmed = command.trim()
  if (trimmed === '' || CONTROL_OPERATOR.test(trimmed)) return undefined
  const tokens = trimmed.split(/\s+/u)
  let index = 0
  while (index < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/u.test(tokens[index] ?? '')) index++
  const head = commandWord(tokens[index] ?? '')
  const second = commandWord(tokens[index + 1] ?? '')
  const third = commandWord(tokens[index + 2] ?? '')
  const packageRunner =
    head === 'pnpm' || head === 'npm' || head === 'npx' || head === 'npm.cmd' || head === 'pnpm.cmd'
  if (packageRunner) {
    const runnerTool = second === 'exec' ? third : second
    if (runnerTool === 'vitest') return 'vitest'
    if (runnerTool === 'tsc') return 'tsc'
    if (runnerTool === 'prettier') return 'prettier'
    return undefined
  }
  if (head === 'git') {
    if (second === 'status') return 'git-status'
    if (second === 'diff') return 'git-diff'
    if (second === 'log') return 'git-log'
    return undefined
  }
  if (head === 'cargo' && second === 'test') return 'cargo-test'
  if (head === 'go' && second === 'test') return 'go-test'
  if (head === 'pytest') return 'pytest'
  if (
    (head === 'python' || head === 'python3' || head === 'py') &&
    second === '-m' &&
    third === 'pytest'
  )
    return 'pytest'
  if (head === 'vitest') return 'vitest'
  if (head === 'tsc') return 'tsc'
  if (head === 'prettier') return 'prettier'
  if (head === 'mypy' || (head === 'python' && second === '-m' && third === 'mypy')) return 'mypy'
  if (head === 'ruff' && second === 'check') return 'ruff-check'
  if (head === 'grep' || head === 'rg') return 'grep'
  if (head === 'find' || head === 'fd') return 'find'
  if (head === 'phpunit') return 'phpunit'
  if (head === 'pest' || head === 'paratest') return 'pest'
  if (head === 'ctest') return 'ctest'
  return undefined
}

type PipeRunner = (
  executable: string,
  args: readonly string[],
  options: ProcessOptions,
) => Promise<ProcessResult>

export interface RtkCompressorOptions {
  executable: () => string | undefined
  spillDir: string
  run?: PipeRunner
}

async function pruneSpills(directory: string): Promise<void> {
  try {
    const names = (await readdir(directory, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.startsWith('rtk-output-'))
      .map((entry) => entry.name)
    if (names.length <= MAX_SPILL_FILES) return
    const dated = await Promise.all(
      names.map(async (name) => {
        const path = join(directory, name)
        return { path, modified: (await stat(path)).mtimeMs }
      }),
    )
    dated.sort((left, right) => left.modified - right.modified)
    for (const entry of dated.slice(0, dated.length - MAX_SPILL_FILES)) {
      await unlink(entry.path).catch(() => {})
    }
  } catch {
    // Cleanup is best-effort; a failed prune never blocks compression.
  }
}

/**
 * Compresses only clean, successful foreground shell output. The command has
 * already run unchanged; failures, truncated streams, stderr and another
 * post-execute listener's content are left untouched. Every failure falls back
 * to the original text.
 */
export class RtkOutputCompressor {
  private readonly executable: () => string | undefined
  private readonly spillDir: string
  private readonly run: PipeRunner

  constructor(options: RtkCompressorOptions) {
    this.executable = options.executable
    this.spillDir = options.spillDir
    this.run = options.run ?? runProcess
  }

  async compress(
    exec: Pick<ToolExecution, 'name' | 'arguments' | 'signal'>,
    result: Readonly<ToolExecutionResult>,
    text: string,
    signal: AbortSignal,
  ): Promise<string | undefined> {
    if (!SHELL_TOOLS.has(exec.name) || result.isError || signal.aborted) return undefined
    const value = foregroundValue(result.value)
    if (
      value === undefined ||
      value.exitCode !== 0 ||
      value.signal !== null ||
      value.timedOut !== false ||
      value.aborted !== false ||
      value.stopped !== undefined ||
      value.sandbox?.denied === true
    )
      return undefined
    const stdout = value.stdout?.text
    const stderr = value.stderr?.text
    if (
      typeof stdout !== 'string' ||
      typeof stderr !== 'string' ||
      stderr !== '' ||
      value.stdout?.truncated !== false ||
      value.stderr?.truncated !== false
    )
      return undefined
    if (stdout === '' || stdout !== text || Buffer.byteLength(stdout) < MIN_OUTPUT_BYTES)
      return undefined
    if (process.env.RTK_DISABLED === '1') return undefined

    const command = commandOf(exec)
    const executable = this.executable()
    if (command === undefined || executable === undefined) return undefined
    if (/^\s*(?:&\s+)?rtk(?:\.exe)?\b/iu.test(command)) return undefined

    const filter = filterForCommand(command)
    const run = await this.run(
      executable,
      filter === undefined ? ['pipe'] : ['pipe', '--filter', filter],
      {
        input: stdout,
        timeoutMs: PIPE_TIMEOUT_MS,
        maxOutputBytes: PIPE_OUTPUT_LIMIT,
        signal,
        env: { RTK_TELEMETRY_DISABLED: '1', NO_COLOR: '1' },
      },
    )
    if (run.error !== undefined || run.timedOut || run.overflowed || run.exitCode !== 0)
      return undefined
    const compressed = run.stdout.toString('utf8')
    if (compressed === '' || compressed === stdout) return undefined

    let spillPath: string
    try {
      await mkdir(this.spillDir, { recursive: true })
      spillPath = join(this.spillDir, `rtk-output-${randomUUID()}.txt`)
      await writeFile(spillPath, stdout, { encoding: 'utf8', mode: 0o600 })
    } catch {
      return undefined
    }
    const body = compressed.endsWith('\n') ? compressed : `${compressed}\n`
    const replacement = `${body}[rtk compressed output; original: ${spillPath}]`
    if (Buffer.byteLength(replacement) >= Buffer.byteLength(stdout)) {
      await unlink(spillPath).catch(() => {})
      return undefined
    }
    void pruneSpills(this.spillDir)
    return replacement
  }
}
