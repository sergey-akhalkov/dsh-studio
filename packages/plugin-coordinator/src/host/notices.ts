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
  followup(message: UserMessage): void
  inject(message: UserMessage): void
}

/** Bound one string without splitting a multi-byte code point. */
export function boundText(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`
}

/** Build one frozen, bounded coordination notice with the custom source. */
export function coordinatorNotice(text: string, summary: string): UserMessage {
  return Object.freeze({
    id: randomUUID() as unknown as MessageId,
    role: 'user',
    content: Object.freeze([{ type: 'text' as const, text: boundText(text, TEXT_MAX_CHARS) }]),
    source: Object.freeze({
      kind: 'coordinator' as const,
      form: 'notice' as const,
      summary: boundText(summary, SUMMARY_MAX_CHARS),
    }),
  }) as UserMessage
}

/**
 * Deliver one coordination notice: a working agent receives injected context,
 * an idle agent one follow-up turn. A disposed agent fails open.
 */
export function deliverNotice(agent: NoticeAgent, text: string, summary: string): void {
  const message = coordinatorNotice(text, summary)
  try {
    if (agent.status === 'running') agent.inject(message)
    else agent.followup(message)
  } catch {
    // A disposed agent simply receives no notice.
  }
}
