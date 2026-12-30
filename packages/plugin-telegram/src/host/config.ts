/** Machine-local Telegram mesh configuration, its documented defaults, and the inert startup decision. */

import z from '@deepseek-ai/schemastery'
import type { MeshConfig } from './mesh/settings.js'

/** Row configuration. Secrets arrive only from the machine-local profile patch. */
export interface Config {
  /** Master switch; the row ships disabled. */
  enabled?: boolean
  /** Bot token from @BotFather. Never logged or committed. */
  token?: string
  /** Numeric Telegram user id of the owner. */
  ownerId?: number
  /** Numeric id of the private forum group, negative for supergroups. */
  chatId?: number
  /** Machine-local node id: 1-64 letters, digits, `.`, `_`, or `-`. */
  instanceId?: string
  /** `getUpdates` long-poll timeout in seconds (default 30). */
  pollTimeoutSec?: number
  /** Bounded approval wait before a fail-closed outcome (default 120000 ms). */
  approvalWaitMs?: number
  /** How long a question message stays answerable (default 900000 ms). */
  questionTtlMs?: number
  /** Quorum-absence timeout before emergency Hub ownership (default 300000 ms). */
  failoverTimeoutMs?: number
  /** An object selects the static certificate mesh; omitting it uses automatic LAN mesh. */
  mesh?: MeshConfig
}

/** Resolved values with defaults applied. */
export interface ResolvedConfig {
  readonly token: string
  readonly ownerId: number
  readonly chatId: number
  readonly instanceId: string
  readonly pollTimeoutSec: number
  readonly approvalWaitMs: number
  readonly questionTtlMs: number
  readonly failoverTimeoutMs: number
}

/** Defaults match the package README. */
export const DEFAULT_CONFIG = {
  pollTimeoutSec: 30,
  approvalWaitMs: 120_000,
  questionTtlMs: 900_000,
  failoverTimeoutMs: 300_000,
} as const

/** Node's maximum timer delay; a longer `setTimeout` fires immediately. */
export const MAX_TIMER_MS = 2_147_483_647

/** The startup result: active with resolved values, or inert with the one logged reason. */
export type ConfigState =
  | { readonly kind: 'active'; readonly config: ResolvedConfig }
  | { readonly kind: 'inert'; readonly reason: string }

function positiveInteger(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : fallback
}

/** Accept a numeric id given as a number or as a decimal string. */
function numericId(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    const parsed = Number(value.trim())
    return Number.isSafeInteger(parsed) ? parsed : undefined
  }
  return undefined
}

/**
 * Resolve the row configuration. The mesh is inert and makes no Telegram
 * request without a token, owner id, chat id, and instance id; a missing value
 * is reported as one informational line by the caller.
 */
export function resolveConfig(config: Config | undefined): ConfigState {
  const value = config ?? {}
  if ((value as { mesh?: unknown }).mesh === false) {
    return {
      kind: 'inert',
      reason: 'local bridge mode was removed; omit mesh to use automatic LAN mesh',
    }
  }
  if (value.enabled === false) return { kind: 'inert', reason: 'disabled by configuration' }
  const token = typeof value.token === 'string' ? value.token.trim() : ''
  if (token === '') return { kind: 'inert', reason: 'token is not configured' }
  const ownerId = numericId(value.ownerId)
  if (ownerId === undefined) return { kind: 'inert', reason: 'ownerId is not configured' }
  const chatId = numericId(value.chatId)
  if (chatId === undefined) return { kind: 'inert', reason: 'chatId is not configured' }
  const instanceId = typeof value.instanceId === 'string' ? value.instanceId.trim() : ''
  if (instanceId === '') return { kind: 'inert', reason: 'instanceId is not configured' }
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(instanceId)) {
    return { kind: 'inert', reason: 'instanceId must be 1-64 letters, digits, ".", "_", or "-"' }
  }
  return {
    kind: 'active',
    config: {
      token,
      ownerId,
      chatId,
      instanceId,
      pollTimeoutSec: Math.min(
        60,
        positiveInteger(value.pollTimeoutSec, DEFAULT_CONFIG.pollTimeoutSec),
      ),
      approvalWaitMs: Math.min(
        MAX_TIMER_MS,
        positiveInteger(value.approvalWaitMs, DEFAULT_CONFIG.approvalWaitMs),
      ),
      questionTtlMs: Math.min(
        MAX_TIMER_MS,
        positiveInteger(value.questionTtlMs, DEFAULT_CONFIG.questionTtlMs),
      ),
      failoverTimeoutMs: Math.min(
        MAX_TIMER_MS,
        positiveInteger(value.failoverTimeoutMs, DEFAULT_CONFIG.failoverTimeoutMs),
      ),
    },
  }
}

function readVolatileField<T>(value: unknown): T | undefined {
  if (
    typeof value === 'object' &&
    value !== null &&
    'get' in value &&
    typeof (value as { get?: unknown }).get === 'function'
  ) {
    return (value as { get(): T | undefined }).get()
  }
  return value as T | undefined
}

/**
 * Unwrap the live references produced for volatile schema fields. Direct
 * callers (tests and embedders) may still pass ordinary values.
 */
export function unwrapConfig(config: Partial<Config> = {}): Config {
  const raw = config as Record<string, unknown>
  return {
    ...raw,
    token: readVolatileField<string>(raw.token),
    ownerId: readVolatileField<number>(raw.ownerId),
    chatId: readVolatileField<number>(raw.chatId),
    instanceId: readVolatileField<string>(raw.instanceId),
  }
}

/**
 * Cordis Config schema for the profile row. It projects the machine-local
 * fields into the native Plugins settings form; the host entry remains the
 * validator for its resolved runtime values.
 */
const configSchema: ReturnType<typeof z.object> = z.object({
  enabled: z.boolean().description('Enable the Telegram LAN mesh runtime'),
  token: z
    .string()
    .role('secret')
    .volatile()
    .description('Bot token from @BotFather; stored only in the machine-local profile'),
  ownerId: z.number().step(1).volatile().description('Numeric Telegram user id of the owner'),
  chatId: z
    .number()
    .step(1)
    .volatile()
    .description('Numeric id of the private forum group (negative for a supergroup)'),
  instanceId: z.string().volatile().description('Optional node id; defaults to the computer name'),
  pollTimeoutSec: z
    .number()
    .min(1)
    .max(60)
    .step(1)
    .description('getUpdates long-poll timeout in seconds'),
  approvalWaitMs: z
    .number()
    .min(1)
    .max(MAX_TIMER_MS)
    .step(1)
    .description('Bounded approval wait before a fail-closed outcome'),
  questionTtlMs: z
    .number()
    .min(1)
    .max(MAX_TIMER_MS)
    .step(1)
    .description('How long an actionable question stays answerable'),
  failoverTimeoutMs: z
    .number()
    .min(1)
    .max(MAX_TIMER_MS)
    .step(1)
    .description('Quorum-absence timeout before emergency Hub ownership'),
  mesh: z
    .any()
    .description('Omit for automatic LAN mesh, or set an object for static certificate mesh'),
})

/** Cordis schema hook consumed by the Plugins page configuration form. */
export const Config: ReturnType<typeof z.object> = configSchema
