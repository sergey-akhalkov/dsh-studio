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
    followup(message: UserMessage): unknown;
    inject(message: UserMessage): unknown;
}
/** Bound one string without splitting a multi-byte code point. */
export declare function boundText(text: string, max: number): string;
/** Build one frozen, bounded coordination notice with the custom source. */
export declare function coordinatorNotice(text: string, summary: string, id?: string): UserMessage;
/** Stable notice identity for one durable per-recipient delivery. */
export declare function deliveryNoticeId(topicId: string, sessionId: string): string;
/** Stable notice identity for the question sent to one coordinator generation. */
export declare function questionNoticeId(topicId: string, sessionId: string): string;
/** How delivery treats an idle recipient. */
export interface NoticeOptions {
    /** `followup` wakes an idle recipient; `skip` leaves it untouched. */
    readonly idle?: 'followup' | 'skip';
}
/**
 * Deliver one coordination notice: a working agent receives injected context,
 * an idle agent one follow-up turn when allowed. Returns whether the agent
 * accepted the message; a rejected or throwing send stays pending for a later
 * retry.
 */
export declare function deliverNotice(agent: NoticeAgent, text: string, summary: string, id?: string, options?: NoticeOptions): Promise<boolean>;
