import type { ContextFormed, UserMessage } from '@deepseek-ai/dsh-llm';
/**
 * Coordination notices carry a plugin source kind so a root can distinguish
 * them from text the user typed. Delivery follows the agent-notice pattern: a
 * follow-up turn wakes an idle agent, injected context reaches a working one.
 */
declare module '@deepseek-ai/dsh-llm' {
    interface MessageSourceMap {
        coordinator: {
            kind: 'coordinator';
        } & ContextFormed;
    }
}
/** The Agent members notice delivery needs. */
export interface NoticeAgent {
    readonly status: 'idle' | 'running';
    followup(message: UserMessage): void;
    inject(message: UserMessage): void;
}
/** Bound one string without splitting a multi-byte code point. */
export declare function boundText(text: string, max: number): string;
/** Build one frozen, bounded coordination notice with the custom source. */
export declare function coordinatorNotice(text: string, summary: string): UserMessage;
/**
 * Deliver one coordination notice: a working agent receives injected context,
 * an idle agent one follow-up turn. A disposed agent fails open.
 */
export declare function deliverNotice(agent: NoticeAgent, text: string, summary: string): void;
