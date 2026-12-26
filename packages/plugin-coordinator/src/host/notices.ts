import { randomUUID } from 'node:crypto'
import type { ContextFormed, MessageId, UserMessage } from '@deepseek-ai/dsh-llm'

/**
 * Coordination notices carry a plugin source kind so a root can distinguish
 * them from text the user typed. Delivery follows the agent-notice pattern: a
 * follow-up turn wakes an idle agent, injected context reaches a working one.
 */

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    coordinator: {
      kind: 'coordinator'
    } & ContextFormed
  }
}

/** Bound for the one-line account kept in the durable log. */
const SUMMARY_MAX_CHARS = 120

/** Bound for the model-facing notice text. */
const TEXT_MAX_CHARS = 4000

/** The Agent members notice delivery needs. */
export interface NoticeAgent {
  readonly status: 'idle' | 'running'
  followup(message: UserMessage): unknown
  inject(message: UserMessage): unknown
}

/** Bound one string without splitting a multi-byte code point. */
export function boundText(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`
}

/** Build one frozen, bounded coordination notice with the custom source. */
export function coordinatorNotice(text: string, summary: string, id?: string): UserMessage {
  return Object.freeze({
    id: (id ?? randomUUID()) as unknown as MessageId,
    role: 'user',
    content: Object.freeze([{ type: 'text' as const, text: boundText(text, TEXT_MAX_CHARS) }]),
    source: Object.freeze({
      kind: 'coordinator' as const,
      form: 'notice' as const,
      summary: boundText(summary, SUMMARY_MAX_CHARS),
    }),
  }) as UserMessage
}

/** Stable notice identity for one durable per-recipient delivery. */
export function deliveryNoticeId(topicId: string, sessionId: string): string {
  return `coordinator-outcome:${topicId}:${sessionId}`
}

/** Stable notice identity for the question sent to one coordinator generation. */
export function questionNoticeId(topicId: string, sessionId: string): string {
  return `coordinator-question:${topicId}:${sessionId}`
}

/** How delivery treats an idle recipient. */
export interface NoticeOptions {
  /** `followup` wakes an idle recipient; `skip` leaves it untouched. */
  readonly idle?: 'followup' | 'skip'
}

/**
 * Deliver one coordination notice: a working agent receives injected context,
 * an idle agent one follow-up turn when allowed. Returns whether the agent
 * accepted the message; a rejected or throwing send stays pending for a later
 * retry.
 */
export async function deliverNotice(
  agent: NoticeAgent,
  text: string,
  summary: string,
  id?: string,
  options: NoticeOptions = {},
): Promise<boolean> {
  const message = coordinatorNotice(text, summary, id)
  const running = agent.status === 'running'
  if (!running && options.idle === 'skip') return false
  try {
    if (running) await agent.inject(message)
    else await agent.followup(message)
    return true
  } catch {
    return false
  }
}
