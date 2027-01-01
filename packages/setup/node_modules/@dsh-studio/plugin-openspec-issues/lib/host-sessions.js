import { SessionHistoryUnavailableError, } from './sessions.js';
/** Native DSH session bridge; it does not introduce a second model runtime. */
export class HostSessionDriver {
    #get;
    #assertCurrent;
    constructor(get, assertCurrent) {
        this.#get = get;
        this.#assertCurrent = assertCurrent;
    }
    #check() {
        this.#assertCurrent?.();
    }
    #controller() {
        return this.#get('sessionController');
    }
    #live() {
        return this.#get('sessions');
    }
    #query() {
        return this.#get('sessionQuery');
    }
    async exists(sessionId) {
        this.#check();
        if (this.#live()?.get?.(sessionId) !== undefined) {
            this.#check();
            return true;
        }
        const query = this.#query();
        if (query?.readSession === undefined) {
            this.#check();
            return false;
        }
        let found;
        try {
            await query.readSession(sessionId);
            found = true;
        }
        catch {
            found = false;
        }
        this.#check();
        return found;
    }
    async ensure(input) {
        this.#check();
        if (await this.exists(input.sessionId)) {
            this.#check();
            return { sessionId: input.sessionId };
        }
        this.#check();
        const controller = this.#controller();
        if (controller?.create === undefined)
            throw new Error('session controller is unavailable');
        this.#check();
        const created = await controller.create({
            workspaceId: input.workspaceId,
            sessionId: input.sessionId,
            agentPreset: input.agentPreset,
        });
        this.#check();
        const actual = typeof created === 'string'
            ? created
            : typeof created === 'object' &&
                created !== null &&
                typeof created.sessionId === 'string'
                ? created.sessionId
                : undefined;
        if (actual !== input.sessionId)
            throw new Error('session controller did not adopt the reserved session id');
        this.#check();
        return { sessionId: actual };
    }
    async events(sessionId, _afterSeq, _nodeId) {
        this.#check();
        const live = this.#live()?.get?.(sessionId);
        if (live?.snapshotEvents !== undefined) {
            const events = live.snapshotEvents();
            this.#check();
            return events;
        }
        const query = this.#query();
        if (query?.readSession === undefined) {
            this.#check();
            throw new SessionHistoryUnavailableError();
        }
        let result;
        try {
            result = await query.readSession(sessionId);
        }
        catch {
            this.#check();
            throw new SessionHistoryUnavailableError();
        }
        if (result === undefined || result === null) {
            this.#check();
            throw new SessionHistoryUnavailableError();
        }
        const events = result.events ?? [];
        this.#check();
        return events;
    }
    async prompt(sessionId, requestId, text, _nodeId) {
        this.#check();
        const controller = this.#controller();
        if (controller?.prompt === undefined) {
            this.#check();
            return { outcome: 'refused', code: 'session-service-unavailable' };
        }
        let cursor = 0;
        try {
            const before = await this.events(sessionId);
            this.#check();
            cursor = before.reduce((max, event) => Math.max(max, event.seq), 0);
        }
        catch (error) {
            if (!(error instanceof SessionHistoryUnavailableError))
                throw error;
            this.#check();
            cursor = 0;
        }
        this.#check();
        let result;
        try {
            result = await controller.prompt({
                requestId,
                sessionId,
                mode: 'queue',
                content: [{ type: 'text', text }],
            }, AbortSignal.timeout(170_000));
        }
        catch {
            this.#check();
            return { outcome: 'unknown', cursor, code: 'delivery-unknown' };
        }
        this.#check();
        const response = result.accepted === true
            ? { outcome: 'accepted', cursor }
            : { outcome: 'refused', cursor, code: 'prompt-refused' };
        this.#check();
        return response;
    }
}
