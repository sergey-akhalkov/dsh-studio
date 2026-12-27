import { flagBool, type ParsedTodArgs, parseTodArgs } from './args.js'

export type CommandKind = 'read' | 'write' | 'unknown'

export interface HardBlock {
  code: 'credential' | 'interactive' | 'indirection' | 'invalid'
  reason: string
}

export interface CommandAssessment {
  kind: CommandKind
  top?: string
  block?: HardBlock
  reason?: string
}

export const READ_COMMANDS: Readonly<Record<string, readonly string[]>> = {
  issue: [
    'list',
    'get',
    'get-comments',
    'get-query-description',
    'get-valid-fields',
    'get-valid-links',
    'current-reference',
  ],
  pr: [
    'list',
    'get',
    'get-patch',
    'get-comments',
    'get-code-comments',
    'get-builds',
    'get-query-description',
    'get-title-and-description-requirement',
    'get-commit-message-requirement',
    'current-reference',
  ],
  build: [
    'list',
    'get',
    'get-log',
    'get-code-problems',
    'get-changes-since-success',
    'get-unit-test-report',
    'get-spec-schema',
    'get-query-description',
  ],
  project: ['list', 'current', 'get', 'get-query-description'],
  stack: ['list', 'view', 'trunk list'],
}

const READ_LEAF_COMMANDS = new Set([
  'help',
  'completion',
  'version',
  'get-login-name',
  'get-unix-timestamp',
  'remote',
  'get-valid-labels',
  'get-commit-message-requirement',
])

const WRITE_COMMANDS: Readonly<Record<string, ReadonlySet<string>>> = {
  issue: new Set([
    'create',
    'edit',
    'change-state',
    'link',
    'unlink',
    'add-comment',
    'edit-comment',
    'log-work',
    'create-branch',
    'checkout',
  ]),
  pr: new Set([
    'create',
    'edit',
    'approve',
    'request-changes',
    'merge',
    'discard',
    'add-comment',
    'edit-comment',
    'add-code-comment',
    'checkout',
  ]),
  build: new Set(['run', 'cancel', 'check-spec']),
  'code-comment': new Set(['add-reply', 'resolve', 'unresolve']),
  stack: new Set(['add', 'rebase', 'remove', 'unstack', 'trunk add', 'trunk remove']),
}

const CREDENTIAL_BLOCK: HardBlock = {
  code: 'credential',
  reason:
    'OneDev credential disclosure and configuration changes are blocked in tod_run; use tod_status for sanitized configuration state and owner-run tod config set instructions.',
}

// Commands with no subcommand path; flags may follow them directly.
const LEAF_COMMANDS = new Set([
  'help',
  'version',
  'get-login-name',
  'get-unix-timestamp',
  'remote',
  'get-valid-labels',
  'get-commit-message-requirement',
  'download',
])

// First-level command groups whose children are themselves subcommands.
const NESTED_COMMAND_GROUPS: Readonly<Record<string, ReadonlySet<string>>> = {
  stack: new Set(['trunk']),
}

function hasFlagsBeforeCommandPath(top: string, parsed: ParsedTodArgs): boolean {
  if (!parsed.sawFlag || LEAF_COMMANDS.has(top)) return false
  const first = parsed.leadingPositionals[0]
  const required = first !== undefined && NESTED_COMMAND_GROUPS[top]?.has(first) ? 2 : 1
  return parsed.leadingPositionals.length < required
}

/**
 * Synchronous exclusions that never depend on dynamic command discovery.
 * These hold under every write policy and are also used by the monotonic guard.
 */
export function hardBlockForArgv(argv: readonly string[]): HardBlock | undefined {
  if (
    argv.length === 0 ||
    argv.some((arg) => arg.includes('\0')) ||
    (argv[0] as string).length === 0
  )
    return { code: 'invalid', reason: 'tod_run requires a non-empty argv without NUL bytes' }
  const top = argv[0] as string
  const informational = argv.length === 1 && ['--help', '-h'].includes(top)
  if (top.startsWith('-') && !informational)
    return {
      code: 'invalid',
      reason:
        'leading tod options before a command are not accepted by tod_run; start argv with the command so credential and write policy apply (only a single --help or -h is allowed).',
    }
  const parsed = parseTodArgs(argv.slice(1))
  const wantsHelp = flagBool(parsed, 'help') && !parsed.ambiguous
  if (top === 'config') return CREDENTIAL_BLOCK
  if (top === 'download') {
    return {
      code: 'credential',
      reason:
        'tod download sends the configured OneDev access token to the resource URL and follows redirects; it is blocked in tod_run. Download resources in the owner terminal.',
    }
  }
  if (wantsHelp) return undefined
  if (hasFlagsBeforeCommandPath(top, parsed))
    return {
      code: 'invalid',
      reason:
        'options before the subcommand path is complete are not accepted by tod_run; start argv with the built-in command and subcommands so credential and write policy apply.',
    }
  return undefined
}

/**
 * Conservative command classification. Unknown commands, subcommands, and
 * options are not reads. Builtins come from the installed help.
 */
export function assessCommand(
  argv: readonly string[],
  builtins: ReadonlySet<string>,
): CommandAssessment {
  const block = hardBlockForArgv(argv)
  if (block !== undefined) return { kind: 'unknown', block, reason: block.reason }
  const top = argv[0] as string
  if (top.startsWith('-')) {
    return ['--help', '-h'].includes(top)
      ? { kind: 'read', top }
      : { kind: 'unknown', top, reason: 'unrecognized top-level option' }
  }
  const parsed = parseTodArgs(argv.slice(1))
  if (!builtins.has(top)) {
    const indirection: HardBlock = {
      code: 'indirection',
      reason: `"${top}" is not a verified built-in tod command; unknown commands are not available through tod_run.`,
    }
    return { kind: 'unknown', top, block: indirection, reason: indirection.reason }
  }
  const wantsHelp = flagBool(parsed, 'help') && !parsed.ambiguous
  if (wantsHelp) return { kind: 'read', top }
  if (parsed.ambiguous)
    return {
      kind: 'unknown',
      top,
      reason: 'arguments use an unrecognized or ambiguous flag form',
    }
  if (READ_LEAF_COMMANDS.has(top)) return { kind: 'read', top }
  const words = parsed.positionals
  const readList = READ_COMMANDS[top] ?? []
  for (const candidate of readList) {
    const parts = candidate.split(' ')
    if (parts.every((part, index) => words[index] === part))
      return { kind: 'read', top, reason: candidate }
  }
  for (const candidate of WRITE_COMMANDS[top] ?? []) {
    const parts = candidate.split(' ')
    if (parts.every((part, index) => words[index] === part))
      return { kind: 'write', top, reason: candidate }
  }
  return { kind: 'unknown', top, reason: 'command or subcommand is not conservatively classified' }
}

/** Short command label safe to put in approval and denial reasons. */
export function summarizeArgv(argv: readonly string[]): string {
  const tokens = argv.slice(0, 2).filter((token) => !token.startsWith('-'))
  return tokens.length === 0 ? 'tod' : `tod ${tokens.join(' ')}`
}
