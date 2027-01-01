/** Native DSH session bridge; it does not introduce a second model runtime. */
export class HostSessionDriver {
    #controller;
    #live;
    #query;
    constructor(get) {
        this.#controller = get('sessionController');
        this.#live = get('sessions');
        this.#query = get('sessionQuery');
    }
    async exists(sessionId) {
        if (this.#live?.get?.(sessionId) !== undefined)
            return true;
        if (this.#query?.readSession === undefined)
            return false;
        try {
            await this.#query.readSession(sessionId);
            return true;
        }
        catch {
            return false;
        }
    }
    async ensure(input) {
        if (await this.exists(input.sessionId))
            return { sessionId: input.sessionId };
        if (this.#controller?.create === undefined)
            throw new Error('session controller is unavailable');
        const created = await this.#controller.create({
            workspaceId: input.workspaceId,
            sessionId: input.sessionId,
            agentPreset: input.agentPreset,
        });
        const actual = typeof created === 'string'
            ? created
            : typeof created === 'object' && created !== null && typeof created.sessionId === 'string'
                ? created.sessionId
                : undefined;
        if (actual !== input.sessionId)
            throw new Error('session controller did not adopt the reserved session id');
        return { sessionId: actual };
    }
    async events(sessionId) {
        const live = this.#live?.get?.(sessionId);
        if (live?.snapshotEvents !== undefined)
            return live.snapshotEvents();
        if (this.#query?.readSession !== undefined) {
            try {
                return (await this.#query.readSession(sessionId)).events ?? [];
            }
            catch {
                return [];
            }
        }
        return [];
    }
    async prompt(sessionId, requestId, text) {
        if (this.#controller?.prompt === undefined)
            return { outcome: 'refused', code: 'session-service-unavailable' };
        const before = await this.events(sessionId);
        const cursor = before.reduce((max, event) => Math.max(max, event.seq), 0);
        try {
            const result = await this.#controller.prompt({
                requestId,
                sessionId,
                mode: 'queue',
                content: [{ type: 'text', text }],
            }, AbortSignal.timeout(170_000));
            return result.accepted === true
                ? { outcome: 'accepted', cursor }
                : { outcome: 'refused', cursor, code: 'prompt-refused' };
        }
        catch {
            return { outcome: 'unknown', cursor, code: 'delivery-unknown' };
        }
    }
}
