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
export function coordinatorNotice(text, summary) {
    return Object.freeze({
        id: randomUUID(),
        role: 'user',
        content: Object.freeze([{ type: 'text', text: boundText(text, TEXT_MAX_CHARS) }]),
        source: Object.freeze({
            kind: 'coordinator',
            form: 'notice',
            summary: boundText(summary, SUMMARY_MAX_CHARS),
        }),
    });
}
/**
 * Deliver one coordination notice: a working agent receives injected context,
 * an idle agent one follow-up turn. A disposed agent fails open.
 */
export function deliverNotice(agent, text, summary) {
    const message = coordinatorNotice(text, summary);
    try {
        if (agent.status === 'running')
            agent.inject(message);
        else
            agent.followup(message);
    }
    catch {
        // A disposed agent simply receives no notice.
    }
}
