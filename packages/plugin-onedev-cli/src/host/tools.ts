import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { ResolvedTodConfig } from './config.js'
import type { TodExecutor } from './executor.js'
import type { HelpCatalog } from './help.js'
import type { TodResolver } from './resolver.js'
import type { TodRunPolicy } from './run-policy.js'
import { parseTodRunArgs } from './run-policy.js'
import type { TodStatusService } from './status.js'
import { TodError } from './types.js'

const JSON_OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args: unknown, value: unknown) => [
    { type: 'text' as const, text: JSON.stringify(value, null, 2) },
  ],
} satisfies ToolDefinition['output']

export const TOD_GUIDANCE_TEXT = [
  'OneDev CLI: check runtime and configuration with `tod_status`; never ask for a token in chat. Configure the server, write-only token, and optional trust-certs path in Settings → Plugins → OneDev CLI; the token is stored in the DSH credentials store, while server URL and trust-certs path stay in profile settings. The owner-terminal `tod config set` command is only a fallback for ~/.config/tod/config. Ambient ONEDEV_* variables remain ignored.',
  'Discover the installed syntax with `tod_help` before guessing flags. `tod_run` takes argv without `tod`, uses no shell, and refuses credential/configuration commands and all `tod download` commands.',
  'Pass `--project` or a qualified reference outside a checkout. Outputs are bounded; a timeout or cancellation may already have reached OneDev, so verify remote state before retrying.',
].join('\n')

export const TOD_GUIDANCE: NonNullable<ToolDefinition['guidance']> = {
  section: 'dsh-studio:onedev-cli',
  order: 'TOOL_BASH',
  text: TOD_GUIDANCE_TEXT,
  retirement: 'The OneDev CLI tools are no longer available; this guidance no longer applies.',
}

export interface TodToolsDeps {
  config: ResolvedTodConfig
  resolver: TodResolver
  status: TodStatusService
  help: HelpCatalog
  executor: TodExecutor
  policy: TodRunPolicy
  /** Observe a settled tod_run call for Session change-request bindings. */
  onCommand?: (
    exec: ToolRunContext,
    argv: readonly string[],
    output: Awaited<ReturnType<TodExecutor['execute']>>,
  ) => void
}

function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

/** Build the three model-facing OneDev CLI tools. */
export function createTodTools(deps: TodToolsDeps): ToolDefinition[] {
  const statusTool: ToolDefinition = {
    name: 'tod_status',
    description:
      'Report the selected OneDev CLI (tod) executable, managed/system versions, update freshness, and sanitized configuration state from saved plugin settings, the DSH credentials store, and the tod config file. When configuration is missing or invalid, directs the owner to Settings → Plugins → OneDev CLI and returns an owner-terminal `tod config set` fallback command. Never returns tokens and remains useful when tod is unavailable.',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    output: JSON_OUTPUT,
    guidance: TOD_GUIDANCE,
    async execute(_args, exec) {
      return deps.status.get(exec)
    },
  }

  const helpTool: ToolDefinition = {
    name: 'tod_help',
    description:
      'Read help from the installed OneDev CLI without running the requested action. Pass a command path such as ["pr","create"], or omit it for root command discovery. Results are paged by UTF-8 byte offset and a bounded byte limit; use it before guessing flags or when tod updates.',
    parameters: {
      type: 'object',
      properties: {
        command: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Command-path tokens without flags, for example ["issue","list"] or ["pr","create"]. Omit for root help.',
        },
        offset: {
          type: 'integer',
          description: 'UTF-8 byte offset of the cached help text; defaults to 0.',
        },
        limit: {
          type: 'integer',
          description:
            'Maximum returned UTF-8 bytes; defaults to the plugin maxOutputBytes and cannot exceed it.',
        },
      },
      additionalProperties: false,
    },
    output: JSON_OUTPUT,
    guidance: TOD_GUIDANCE,
    async execute(args, exec) {
      const record = recordOf(args)
      const command = record.command === undefined ? [] : record.command
      if (!Array.isArray(command) || command.some((token) => typeof token !== 'string'))
        throw new TodError(
          'tod_help command must be an array of command-name strings',
          'TOD_INVALID_ARGUMENT',
        )
      if (
        record.offset !== undefined &&
        (typeof record.offset !== 'number' || !Number.isInteger(record.offset))
      )
        throw new TodError('tod_help offset must be a non-negative integer', 'TOD_INVALID_ARGUMENT')
      if (
        record.limit !== undefined &&
        (typeof record.limit !== 'number' || !Number.isInteger(record.limit))
      )
        throw new TodError('tod_help limit must be a positive integer', 'TOD_INVALID_ARGUMENT')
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
    name: 'tod_run',
    description:
      'Run a verified built-in OneDev CLI command with explicit argv without the "tod" executable name and with the owner-saved connection settings. No shell is used. Read/write operations follow writePolicy; configuration/credential commands and all `tod download` commands are refused. Use tod_help for flags. Returns exit code, bounded stdout/stderr, truncation flags, timeout/cancellation state, and executable/sandbox facts; never retries an uncertain mutation.',
    parameters: {
      type: 'object',
      properties: {
        argv: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Command and arguments excluding the tod executable, for example ["issue","get","PROJ-123"].',
        },
        cwd: {
          type: 'string',
          description:
            'Optional working directory, absolute or relative to the invoking session workspace.',
        },
        timeoutMs: {
          type: 'integer',
          description: 'Optional execution deadline in milliseconds; at most 900000.',
        },
        maxOutputBytes: {
          type: 'integer',
          description:
            'Optional combined returned stdout/stderr budget in UTF-8 bytes; at most 262144.',
        },
      },
      required: ['argv'],
      additionalProperties: false,
    },
    output: JSON_OUTPUT,
    guidance: TOD_GUIDANCE,
    async execute(rawArgs, exec: ToolRunContext) {
      const parsed = parseTodRunArgs(rawArgs, deps.config)
      const { executable, assessment } = await deps.policy.assess(exec, parsed)
      if (assessment.block !== undefined) throw new TodError(assessment.block.reason, 'TOD_BLOCKED')
      if (deps.config.writePolicy === 'deny' && assessment.kind !== 'read')
        throw new TodError(
          `writePolicy "deny" permits only conservatively classified reads; this ${assessment.kind} operation is refused.`,
          'TOD_BLOCKED',
        )
      const output = await deps.executor.execute(exec, executable, parsed.argv, {
        ...(parsed.cwd === undefined ? {} : { cwd: parsed.cwd }),
        ...(parsed.timeoutMs === undefined ? {} : { timeoutMs: parsed.timeoutMs }),
        ...(parsed.maxOutputBytes === undefined ? {} : { maxOutputBytes: parsed.maxOutputBytes }),
      })
      try {
        deps.onCommand?.(exec, parsed.argv, output)
      } catch {
        // Binding observation must never fail the tod command that already ran.
      }
      return output
    },
  }

  return [statusTool, helpTool, runTool]
}
