/**
 * The narrow DSH surfaces the Telegram mesh uses, declared structurally so the
 * plugin depends only on `@deepseek-ai/cordis` at type-check time.
 */
/** Narrow an unknown to a plain record. */
export function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/** Read a `turn/end` event, or undefined for any other event. */
export function turnEndOf(event) {
    if (event.type !== 'turn/end' || !isRecord(event.data))
        return undefined;
    const turn = event.data.turn;
    const reason = event.data.reason;
    if (typeof turn !== 'number' || !isRecord(reason) || typeof reason.kind !== 'string') {
        return undefined;
    }
    if (reason.kind !== 'error' || !isRecord(reason.error)) {
        return { turn, kind: reason.kind };
    }
    const message = reason.error.message;
    const code = reason.error.code;
    return {
        turn,
        kind: reason.kind,
        errorText: typeof message === 'string' ? message : undefined,
        errorCode: typeof code === 'string' ? code : undefined,
    };
}
/** Whether a content block is text with a string body; object bodies are ignored. */
function isTextBlock(block) {
    return isRecord(block) && block.type === 'text' && typeof block.text === 'string';
}
/** Read one `assistant/message` event's text, or undefined when it carries none. */
export function assistantTextMessageOf(event) {
    if (event.type !== 'assistant/message' || !isRecord(event.data))
        return undefined;
    const turn = event.data.turn;
    const message = event.data.message;
    if (typeof turn !== 'number' || !isRecord(message))
        return undefined;
    if (!Array.isArray(message.content))
        return undefined;
    const text = message.content
        .filter(isTextBlock)
        .map((block) => block.text)
        .join('\n')
        .trim();
    if (text === '')
        return undefined;
    const id = message.id;
    // Distinct namespaces: an explicit id "seq:7" can never collide with a fallback.
    const messageId = typeof id === 'string' && id !== '' ? `id:${id}` : `seq:${String(event.seq)}`;
    return { turn, messageId, seq: event.seq, text };
}
/** Read the last assistant text message of one turn, or undefined when it has none. */
export function assistantTextMessageOfTurn(events, turn) {
    for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index];
        if (event === undefined)
            continue;
        const message = assistantTextMessageOf(event);
        if (message?.turn === turn)
            return message;
    }
    return undefined;
}
/**
 * Read one direct owner prompt: only a `user/message` whose source kind is
 * `user`, whose string text blocks join to non-empty text, and whose request
 * identity is outside the mesh's reserved namespace.
 */
export function ownerPromptMessageOf(event, reservedRequestPrefix) {
    if (event.type !== 'user/message' || !isRecord(event.data))
        return undefined;
    const data = event.data;
    const source = data.source;
    if (!isRecord(source) || source.kind !== 'user')
        return undefined;
    const requestId = messageSourceRequestId(data);
    if (requestId?.startsWith(reservedRequestPrefix))
        return undefined;
    if (!Array.isArray(data.content))
        return undefined;
    const text = data.content
        .filter(isTextBlock)
        .map((block) => block.text)
        .join('\n')
        .trim();
    if (text === '')
        return undefined;
    const id = data.id;
    // Distinct namespaces: an explicit id "seq:7" can never collide with a fallback.
    const messageId = typeof id === 'string' && id !== '' ? `id:${id}` : `seq:${String(event.seq)}`;
    return { messageId, seq: event.seq, text };
}
/** The highest turn that started and has not ended in a session log. */
export function openTurnOf(events) {
    const open = new Set();
    for (const event of events) {
        if (!isRecord(event.data) || typeof event.data.turn !== 'number')
            continue;
        if (event.type === 'turn/start')
            open.add(event.data.turn);
        else if (event.type === 'turn/end')
            open.delete(event.data.turn);
    }
    let highest;
    for (const turn of open) {
        if (highest === undefined || turn > highest)
            highest = turn;
    }
    return highest;
}
/** Whether a session is a root session (not a subagent child or fork child). */
export function isRootSession(session) {
    return (session.header.origin !== 'subagent' &&
        session.header.isSeeded !== true &&
        session.header.parentSession === undefined);
}
/** Extract an error message without ever printing the request that produced it. */
export function errorMessageOf(error) {
    if (error instanceof Error)
        return error.message;
    if (isRecord(error) && typeof error.message === 'string')
        return error.message;
    return 'unknown error';
}
/** The RPC/request identity one session message carries (DSH writes `source.rpcId`). */
function messageSourceRequestId(message) {
    if (!isRecord(message))
        return undefined;
    const source = message.source;
    if (!isRecord(source))
        return undefined;
    const id = source.rpcId ?? source.requestId;
    return typeof id === 'string' ? id : undefined;
}
/** DSH's terminal no-answerer sentinel for the question waterfall. */
export const NO_PROVIDER = Object.assign(new Error('no question answerer remains'), 
// DSH restores waterfall failures only when the name and code are both present.
{ name: 'UserQuestionError', code: 'NO_PROVIDER' });
