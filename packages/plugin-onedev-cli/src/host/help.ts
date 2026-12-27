import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { HARD_CAPTURE_BYTES } from './config.js'
import type { ExecutableInfo, TodHelpOutput, TodRunOutput } from './types.js'
import { TodError } from './types.js'

/** Fallback only when a recognized root help page has no parseable command lines. */
const FALLBACK_ROOT_COMMANDS = [
  'build',
  'code-comment',
  'completion',
  'config',
  'download',
  'get-commit-message-requirement',
  'get-login-name',
  'get-unix-timestamp',
  'get-valid-labels',
  'help',
  'issue',
  'pr',
  'project',
  'remote',
  'stack',
  'version',
] as const

interface HelpEntry {
  text: string
  totalBytes: number
}

export interface HelpCatalogOptions {
  runHelp(
    exec: ToolExecution,
    executable: ExecutableInfo,
    args: string[],
    options: { timeoutMs: number; maxOutputBytes: number },
  ): Promise<TodRunOutput>
  defaultLimit: number
  maxLimit: number
  timeoutMs: number
}

function parseCommandTokens(command: readonly string[]): string[] {
  if (command.length > 8)
    throw new TodError('tod_help accepts at most 8 command-path tokens', 'TOD_INVALID_ARGUMENT')
  return command.map((token) => {
    if (
      typeof token !== 'string' ||
      token.length === 0 ||
      token.length > 64 ||
      !/^[a-z][a-z0-9-]*$/iu.test(token)
    )
      throw new TodError(
        'tod_help command tokens must be command names without flags or whitespace',
        'TOD_INVALID_ARGUMENT',
      )
    return token
  })
}

/** Parse command names from Cobra's `Available Commands:` section only. */
function parseCommandNames(helpText: string): Set<string> {
  const commands = new Set<string>()
  let section = false
  for (const line of helpText.split(/\r?\n/u)) {
    if (line.length > 0 && !/^\s/u.test(line)) {
      section = line.trim() === 'Available Commands:'
      continue
    }
    if (!section) continue
    const match = /^\s{2}([a-z][a-z0-9-]*)(?:\s{2,}|\s*$)/u.exec(line)
    if (match?.[1] !== undefined) commands.add(match[1])
  }
  return commands
}

/** Parse built-in top-level tod commands from installed Cobra help. */
export function parseRootCommands(helpText: string): ReadonlySet<string> {
  const commands = parseCommandNames(helpText)
  commands.add('help')
  if (commands.size <= 1) for (const name of FALLBACK_ROOT_COMMANDS) commands.add(name)
  return commands
}

function abortError(message: string): Error {
  const error = new Error(message)
  error.name = 'AbortError'
  return error
}

function sliceUtf8Bytes(
  text: string,
  offset: number,
  limit: number,
): { text: string; start: number; end: number } {
  const bytes = Buffer.from(text, 'utf8')
  let start = Math.min(Math.max(0, offset), bytes.byteLength)
  while (start > 0 && start < bytes.byteLength && ((bytes[start] as number) & 0xc0) === 0x80)
    start -= 1
  let end = Math.min(bytes.byteLength, start + limit)
  while (end < bytes.byteLength && end > start && ((bytes[end] as number) & 0xc0) === 0x80) end += 1
  return { text: bytes.subarray(start, end).toString('utf8'), start, end }
}

/**
 * Caches installed-version help by executable and command path. Pagination is
 * over the bounded captured help text and cannot bypass capture limits.
 */
export class HelpCatalog {
  readonly #options: HelpCatalogOptions
  readonly #entries = new Map<string, HelpEntry>()
  readonly #roots = new Map<string, ReadonlySet<string>>()
  readonly #children = new Map<string, ReadonlySet<string>>()

  constructor(options: HelpCatalogOptions) {
    this.#options = options
  }

  clear(): void {
    this.#entries.clear()
    this.#roots.clear()
    this.#children.clear()
  }

  #key(executable: ExecutableInfo, tokens: readonly string[]): string {
    return `${executable.path}\0${executable.version}\0${tokens.join(' ')}`
  }

  async #load(
    exec: ToolExecution,
    executable: ExecutableInfo,
    command: readonly string[],
  ): Promise<HelpEntry> {
    const key = this.#key(executable, command)
    const cached = this.#entries.get(key)
    if (cached !== undefined) return cached
    // `tod help <command>` validates the tod config before printing anything;
    // Cobra's `--help` flag does not, so every path uses the flag form.
    const args = command.length === 0 ? ['--help'] : [...command, '--help']
    const result = await this.#options.runHelp(exec, executable, args, {
      timeoutMs: this.#options.timeoutMs,
      maxOutputBytes: HARD_CAPTURE_BYTES,
    })
    if (result.cancelled) throw abortError('tod_help cancelled')
    if (result.timedOut)
      throw new TodError('tod_help timed out before the installed help was read', 'TOD_RUNTIME')
    if (result.exitCode !== 0) {
      const detail = result.stderr.trim().split(/\r?\n/u)[0]
      throw new TodError(
        `tod_help failed${result.exitCode === null ? '' : ` with exit code ${result.exitCode}`}${detail === undefined || detail === '' ? '' : `: ${detail}`}`,
        'TOD_RUNTIME',
      )
    }
    const entry: HelpEntry = { text: result.stdout, totalBytes: result.stdoutBytes }
    this.#entries.set(key, entry)
    while (this.#entries.size > 32) {
      const oldest = this.#entries.keys().next().value as string | undefined
      if (oldest === undefined) break
      this.#entries.delete(oldest)
    }
    return entry
  }

  async #rootCommands(
    exec: ToolExecution,
    executable: ExecutableInfo,
  ): Promise<ReadonlySet<string>> {
    const key = `${executable.path}\0${executable.version}`
    const cached = this.#roots.get(key)
    if (cached !== undefined) return cached
    const root = await this.#load(exec, executable, [])
    const commands = parseRootCommands(root.text)
    this.#roots.set(key, commands)
    return commands
  }

  async #childrenOf(
    exec: ToolExecution,
    executable: ExecutableInfo,
    parent: readonly string[],
  ): Promise<ReadonlySet<string>> {
    const key = `${executable.path}\0${executable.version}\0${parent.join(' ')}`
    const cached = this.#children.get(key)
    if (cached !== undefined) return cached
    const entry = await this.#load(exec, executable, parent)
    const children = parseCommandNames(entry.text)
    this.#children.set(key, children)
    return children
  }

  /** Reject unknown or unlisted nested paths before dispatch. */
  async #validatePath(
    exec: ToolExecution,
    executable: ExecutableInfo,
    tokens: readonly string[],
  ): Promise<void> {
    if (tokens.length === 0) return
    const root = await this.#rootCommands(exec, executable)
    if (!root.has(tokens[0] as string))
      throw new TodError(
        `tod_help only exposes verified built-in commands; "${tokens[0]}" is not a built-in command`,
        'TOD_INVALID_ARGUMENT',
      )
    let parent = [tokens[0] as string]
    for (const token of tokens.slice(1)) {
      const children = await this.#childrenOf(exec, executable, parent)
      if (!children.has(token))
        throw new TodError(
          `tod_help does not expose "${[...parent, token].join(' ')}" as a built-in command`,
          'TOD_INVALID_ARGUMENT',
        )
      parent = [...parent, token]
    }
  }

  /** Live top-level built-in commands for the installed executable. */
  async builtins(exec: ToolExecution, executable: ExecutableInfo): Promise<ReadonlySet<string>> {
    return this.#rootCommands(exec, executable)
  }

  /** Return one bounded help page for an installed command path. */
  async get(
    exec: ToolExecution,
    executable: ExecutableInfo,
    command: readonly string[],
    offset = 0,
    limit?: number,
  ): Promise<TodHelpOutput> {
    const tokens = parseCommandTokens(command)
    if (!Number.isInteger(offset) || offset < 0)
      throw new TodError('tod_help offset must be a non-negative integer', 'TOD_INVALID_ARGUMENT')
    const selectedLimit = limit ?? this.#options.defaultLimit
    if (
      !Number.isInteger(selectedLimit) ||
      selectedLimit <= 0 ||
      selectedLimit > this.#options.maxLimit
    )
      throw new TodError(
        `tod_help limit must be a positive integer no greater than ${this.#options.maxLimit}`,
        'TOD_INVALID_ARGUMENT',
      )
    await this.#validatePath(exec, executable, tokens)
    const entry = await this.#load(exec, executable, tokens)
    const page = sliceUtf8Bytes(entry.text, offset, selectedLimit)
    return {
      executable,
      command: tokens,
      text: page.text,
      offsetBytes: page.start,
      limitBytes: selectedLimit,
      totalBytes: entry.totalBytes,
      nextOffset: page.end,
      truncated: page.end < entry.totalBytes,
    }
  }
}
