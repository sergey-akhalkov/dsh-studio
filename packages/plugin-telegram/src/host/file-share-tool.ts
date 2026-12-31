/** Model-facing tool for sharing one local artifact in the current session's Telegram topic. */
import { resolve } from 'node:path'
import type { Connector } from './mesh/connector.js'
import { type AgentLike, isRootSession } from './surfaces.js'

export const TELEGRAM_FILE_TOOL = 'telegram_send_file'

/** Narrow tool registry surface used by the Host plugin entry. */
export interface ToolRegistryLike {
  register(tool: TelegramFileToolDefinition): (() => void) | undefined
}

/** Narrow tool execution payload supplied by the Host. */
export interface ToolExecutionLike {
  readonly agent?: AgentLike
  readonly signal: AbortSignal
}

/** Tool registration shape accepted by the Host tool registry. */
export interface TelegramFileToolDefinition {
  readonly name: string
  readonly description: string
  readonly parameters: Record<string, unknown>
  readonly output: {
    readonly schema: Record<string, unknown>
    render(args: unknown, value: unknown): readonly unknown[]
  }
  execute(args: unknown, exec: ToolExecutionLike): Promise<{ readonly text: string }>
}

const TOOL_OUTPUT_SCHEMA = {
  type: 'object',
  properties: { text: { type: 'string' } },
  required: ['text'],
  additionalProperties: false,
}

/** Resolve the active mesh runtime while the plugin is serving a Hub or Connector. */
export function createTelegramFileTool(
  getRuntime: () => { readonly connector: Pick<Connector, 'shareFile'> } | undefined,
): TelegramFileToolDefinition {
  return {
    name: TELEGRAM_FILE_TOOL,
    description:
      'Share one local file with the owner in this session\u2019s Telegram topic. Call it when you finish a user-facing artifact for Telegram: an HTML report or page, a GIF, a video, a screenshot, an image, a PDF, or another finished file \u2014 including a page you already presented with `present`; `present` alone does not send files to Telegram. Source-code and credential files are refused. Relative paths resolve against the session working directory. Files are sent immediately as a Telegram animation (GIF or silent H.264 MP4) or document; the maximum upload is 50 MiB. Returns the Telegram message id, so do not call it again when a prior call reported success.',
    parameters: {
      type: 'object',
      properties: {
        file_path: {
          type: 'string',
          description:
            'Path of the local file to share, absolute or relative to the session working directory.',
        },
        caption: {
          type: 'string',
          description: 'Optional short plain-text caption, at most 1024 characters.',
        },
      },
      required: ['file_path'],
      additionalProperties: false,
    },
    output: {
      schema: TOOL_OUTPUT_SCHEMA,
      render: (_args, value) => {
        const record =
          typeof value === 'object' && value !== null ? (value as { text?: unknown }) : undefined
        return [
          { type: 'text' as const, text: typeof record?.text === 'string' ? record.text : '' },
        ]
      },
    },
    execute: async (raw, exec) => {
      const args =
        typeof raw === 'object' && raw !== null && !Array.isArray(raw)
          ? (raw as Record<string, unknown>)
          : {}
      for (const key of Object.keys(args)) {
        if (key !== 'file_path' && key !== 'caption') {
          throw new Error(`telegram_send_file does not accept ${key}`)
        }
      }
      const filePath = args.file_path
      if (typeof filePath !== 'string' || filePath.trim() === '') {
        throw new Error('telegram_send_file requires a non-empty file_path string')
      }
      if (filePath.length > 4096) {
        throw new Error('telegram_send_file file_path is too long')
      }
      const caption = args.caption
      if (caption !== undefined && typeof caption !== 'string') {
        throw new Error('telegram_send_file caption must be a string')
      }
      if (caption !== undefined && [...caption].length > 1024) {
        throw new Error('telegram_send_file caption must be at most 1024 characters')
      }
      const agent = exec.agent
      if (agent === undefined) throw new Error('telegram_send_file requires a calling agent')
      if (!isRootSession(agent.session)) {
        throw new Error('telegram_send_file is available only in a root session')
      }
      const runtime = getRuntime()
      if (runtime === undefined) {
        throw new Error(
          'The Telegram bridge is not connected yet; finish cluster enrollment or wait for the Hub.',
        )
      }
      const cwd = agent.session.header.cwd ?? process.cwd()
      const result = await runtime.connector.shareFile({
        sessionId: agent.session.id,
        path: resolve(cwd, filePath),
        ...(caption === undefined ? {} : { caption }),
        signal: exec.signal,
      })
      return {
        text: `Sent "${result.name}" (${result.bytes} bytes) to the session's Telegram topic (message ${result.messageId}).`,
      }
    },
  }
}
