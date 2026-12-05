/**
 * The eligible prior conversation of one session: direct owner prompts and
 * assistant text, resolved from the live store or from a cold stored log. The
 * import itself lives on the session observer's queue, behind the live events.
 */
import { assistantTextMessageOf, errorMessageOf, ownerPromptMessageOf, } from './surfaces.js';
/** Resolve one session's history from its live snapshot or its cold stored log. */
export class HistorySource {
    options;
    constructor(options) {
        this.options = options;
    }
    async read(sessionId, belowSeq) {
        const live = this.options.sessions?.get(sessionId);
        if (live !== undefined)
            return historyOf(live.snapshotEvents(), belowSeq);
        const query = this.options.sessionQuery;
        if (query === undefined) {
            this.options.warn?.(`history unavailable for ${sessionId.slice(0, 8)}: no session query service`);
            return undefined;
        }
        try {
            const events = await query.inspectSession(sessionId, (session) => [
                ...session.snapshotEvents(),
            ]);
            return historyOf(events, belowSeq);
        }
        catch (error) {
            this.options.warn?.(`history read failed for ${sessionId.slice(0, 8)}: ${errorMessageOf(error)}`);
            return undefined;
        }
    }
}
/** The latest event sequence plus one; an empty log has cutoff zero. */
export function cutoffOf(events) {
    let latest = -1;
    for (const event of events) {
        if (typeof event.seq === 'number' && event.seq > latest)
            latest = event.seq;
    }
    return latest + 1;
}
/**
 * Read one event log into its eligible history: only direct owner prompts and
 * assistant text below the cutoff; tool calls, results, reasoning, and commands
 * are never history.
 */
export function historyOf(events, belowSeq) {
    const cutoff = belowSeq ?? cutoffOf(events);
    const messages = [];
    for (const event of events) {
        if (event.seq >= cutoff)
            continue;
        const prompt = ownerPromptMessageOf(event);
        if (prompt !== undefined) {
            messages.push({ kind: 'prompt', seq: prompt.seq, text: prompt.text });
            continue;
        }
        const assistant = assistantTextMessageOf(event);
        if (assistant !== undefined) {
            messages.push({ kind: 'assistant', seq: assistant.seq, text: assistant.text });
        }
    }
    return { cutoff, messages };
}
