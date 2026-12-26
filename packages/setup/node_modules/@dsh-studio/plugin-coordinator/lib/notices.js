import { randomUUID } from 'node:crypto';
/** Bound for the one-line account kept in the durable log. */
const SUMMARY_MAX_CHARS = 120;
/** Bound for the model-facing notice text. */
const TEXT_MAX_CHARS = 4000;
/** Bound one string without splitting a multi-byte code point. */
export function boundText(text, max) {
    return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`;
}
/** Build one frozen, bounded coordination notice with the custom source. */
export function coordinatorNotice(text, summary, id) {
    return Object.freeze({
        id: (id ?? randomUUID()),
        role: 'user',
        content: Object.freeze([{ type: 'text', text: boundText(text, TEXT_MAX_CHARS) }]),
        source: Object.freeze({
            kind: 'coordinator',
            form: 'notice',
            summary: boundText(summary, SUMMARY_MAX_CHARS),
        }),
    });
}
/** Stable notice identity for one durable per-recipient delivery. */
export function deliveryNoticeId(topicId, sessionId) {
    return `coordinator-outcome:${topicId}:${sessionId}`;
}
/** Stable notice identity for the question sent to one coordinator generation. */
export function questionNoticeId(topicId, sessionId) {
    return `coordinator-question:${topicId}:${sessionId}`;
}
/**
 * Deliver one coordination notice: a working agent receives injected context,
 * an idle agent one follow-up turn when allowed. Returns whether the agent
 * accepted the message; a rejected or throwing send stays pending for a later
 * retry.
 */
export async function deliverNotice(agent, text, summary, id, options = {}) {
    const message = coordinatorNotice(text, summary, id);
    const running = agent.status === 'running';
    if (!running && options.idle === 'skip')
        return false;
    try {
        if (running)
            await agent.inject(message);
        else
            await agent.followup(message);
        return true;
    }
    catch {
        return false;
    }
}
