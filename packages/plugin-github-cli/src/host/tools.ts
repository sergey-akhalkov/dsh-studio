import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { ResolvedGhConfig } from './config.js'
import type { GhExecutor } from './executor.js'
import type { HelpCatalog } from './help.js'
import type { GhResolver } from './resolver.js'
import type { GhRunPolicy } from './run-policy.js'
import { parseGhRunArgs } from './run-policy.js'
import type { GhStatusService } from './status.js'
import { GhError } from './types.js'

const JSON_OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args: unknown, value: unknown) => [
    { type: 'text' as const, text: JSON.stringify(value, null, 2) },
  ],
} satisfies ToolDefinition['output']

export const GH_GUIDANCE_TEXT = [
  'GitHub CLI: check runtime and login with `gh_status`; never ask for a PAT and offer its owner-terminal login command when login is needed.',
  'Discover the installed syntax with `gh_help` before guessing flags. `gh_run` takes argv without `gh`, uses no shell, and refuses authentication/credential operations, browser/editor flows, aliases, and extension execution.',
  'Pass `repo` or `hostname` when targeting elsewhere, without duplicating them in argv. Outputs are bounded; a timeout or cancellation may already have reached GitHub, so verify remote state before retrying.',
].join('\n')

export const GH_GUIDANCE: NonNullable<ToolDefinition['guidance']> = {
  section: 'dsh-studio:github-cli',
  order: 'TOOL_BASH',
  text: GH_GUIDANCE_TEXT,
  retirement: 'The GitHub CLI tools are no longer available; this guidance no longer applies.',
}

export interface GhToolsDeps {
  config: ResolvedGhConfig
  resolver: GhResolver
  status: GhStatusService
  help: HelpCatalog
  executor: GhExecutor
  policy: GhRunPolicy
}

function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

/** Build the three model-facing GitHub CLI tools. */
export function createGhTools(deps: GhToolsDeps): ToolDefinition[] {
  const statusTool: ToolDefinition = {
    name: 'gh_status',
    description:
      'Report the selected GitHub CLI executable, managed/system versions, update freshness, and sanitized authentication state. When login is needed, returns an owner-terminal browser-login command. Never returns tokens and remains useful when gh is unavailable.',
    parameters: {
      type: 'object',
      properties: {
        hostname: {
          type: 'string',
          description:
            'Optional GitHub host to check, for example github.com or a GitHub Enterprise host. Defaults to github.com.',
        },
      },
      additionalProperties: false,
    },
    output: JSON_OUTPUT,
    guidance: GH_GUIDANCE,
    async execute(args, exec) {
      const hostname = recordOf(args).hostname
      if (hostname !== undefined && typeof hostname !== 'string')
        throw new GhError('gh_status hostname must be a string', 'GH_INVALID_ARGUMENT')
      return deps.status.get(exec, hostname)
    },
  }

  const helpTool: ToolDefinition = {
    name: 'gh_help',
    description:
      'Read help from the installed GitHub CLI without running the requested action. Pass a command path such as ["pr","create"], or omit it for root command discovery. Results are paged by UTF-8 byte offset and a bounded byte limit; use it before guessing flags or when gh updates.',
    parameters: {
      type: 'object',
      properties: {
        command: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Command-path tokens without flags, for example ["api"] or ["pr","create"]. Omit for root help.',
        },
        offset: {
          type: 'integer',
          minimum: 0,
          description: 'UTF-8 byte offset of the cached help text; defaults to 0.',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          description:
            'Maximum returned UTF-8 bytes; defaults to the plugin maxOutputBytes and cannot exceed it.',
        },
      },
      additionalProperties: false,
    },
    output: JSON_OUTPUT,
    guidance: GH_GUIDANCE,
    async execute(args, exec) {
      const record = recordOf(args)
      const command = record.command === undefined ? [] : record.command
      if (!Array.isArray(command) || command.some((token) => typeof token !== 'string'))
        throw new GhError(
          'gh_help command must be an array of command-name strings',
          'GH_INVALID_ARGUMENT',
        )
      if (
        record.offset !== undefined &&
        (typeof record.offset !== 'number' || !Number.isInteger(record.offset))
      )
        throw new GhError('gh_help offset must be a non-negative integer', 'GH_INVALID_ARGUMENT')
      if (
        record.limit !== undefined &&
        (typeof record.limit !== 'number' || !Number.isInteger(record.limit))
      )
        throw new GhError('gh_help limit must be a positive integer', 'GH_INVALID_ARGUMENT')
      const executable = await deps.resolver.select()
      return deps.help.get(
        exec,
        executable,
        command as string[],
        record.offset as number | undefined,
        record.limit as number | undefined,
      )
    },
  }

  const runTool: ToolDefinition = {
    name: 'gh_run',
    description:
      'Run a verified built-in GitHub CLI command with explicit argv without the "gh" executable name. No shell is used. Read/write operations follow writePolicy; credential and authentication commands, browser/editor forms, aliases, and extension execution are refused. Use gh_help for flags. Returns exit code, bounded stdout/stderr, truncation flags, timeout/cancellation state, and executable/sandbox facts; never retries an uncertain mutation.',
    parameters: {
      type: 'object',
      properties: {
        argv: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          description:
            'Command and arguments excluding the gh executable, for example ["pr","view","123","--json","title,state"].',
        },
        cwd: {
          type: 'string',
          description:
            'Optional working directory, absolute or relative to the invoking session workspace.',
        },
        hostname: {
          type: 'string',
          description:
            'Optional validated GitHub host set as GH_HOST for this call; do not also pass --hostname in argv.',
        },
        repo: {
          type: 'string',
          description:
            'Optional [HOST/]OWNER/REPO context set as GH_REPO; do not also pass --repo/-R in argv.',
        },
        timeoutMs: {
          type: 'integer',
          minimum: 1,
          description: 'Optional execution deadline in milliseconds; at most 900000.',
        },
        maxOutputBytes: {
          type: 'integer',
          minimum: 1,
          description:
            'Optional combined returned stdout/stderr budget in UTF-8 bytes; at most 262144.',
        },
      },
      required: ['argv'],
      additionalProperties: false,
    },
    output: JSON_OUTPUT,
    guidance: GH_GUIDANCE,
    async execute(rawArgs, exec: ToolRunContext) {
      const parsed = parseGhRunArgs(rawArgs, deps.config)
      const { executable, assessment } = await deps.policy.assess(exec, parsed)
      if (assessment.block !== undefined) throw new GhError(assessment.block.reason, 'GH_BLOCKED')
      if (deps.config.writePolicy === 'deny' && assessment.kind !== 'read')
        throw new GhError(
          `writePolicy "deny" permits only conservatively classified reads; this ${assessment.kind} operation is refused.`,
          'GH_BLOCKED',
        )
      return deps.executor.execute(exec, executable, parsed.argv, {
        ...(parsed.cwd === undefined ? {} : { cwd: parsed.cwd }),
        ...(parsed.hostname === undefined ? {} : { hostname: parsed.hostname }),
        ...(parsed.repo === undefined ? {} : { repo: parsed.repo }),
        ...(parsed.timeoutMs === undefined ? {} : { timeoutMs: parsed.timeoutMs }),
        ...(parsed.maxOutputBytes === undefined ? {} : { maxOutputBytes: parsed.maxOutputBytes }),
      })
    },
  }

  return [statusTool, helpTool, runTool]
}
