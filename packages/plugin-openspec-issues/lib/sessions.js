export class SessionHistoryUnavailableError extends Error {
    constructor(message = 'session history is unavailable') {
        super(message);
        this.name = 'SessionHistoryUnavailableError';
    }
}
function recordOf(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
        ? value
        : undefined;
}
export function promptCompletion(events, requestId, afterSeq) {
    let currentTurn;
    let promptTurn;
    let promptSeq;
    for (const event of [...events].sort((left, right) => left.seq - right.seq)) {
        const data = recordOf(event.data);
        if (event.type === 'turn/start' && typeof data?.turn === 'number') {
            currentTurn = data.turn;
            continue;
        }
        if (promptTurn === undefined &&
            event.seq > afterSeq &&
            event.type === 'user/message' &&
            recordOf(data?.source)?.rpcId === requestId &&
            currentTurn !== undefined) {
            promptTurn = currentTurn;
            promptSeq = event.seq;
            continue;
        }
        if (promptTurn !== undefined &&
            promptSeq !== undefined &&
            event.type === 'turn/end' &&
            data?.turn === promptTurn &&
            event.seq > promptSeq) {
            return { found: true, completed: true, turn: promptTurn };
        }
    }
    return promptTurn === undefined
        ? { found: false, completed: false }
        : { found: true, completed: false, turn: promptTurn };
}
