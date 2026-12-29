function sessionOfResolved(value) {
    if (typeof value !== 'object' || value === null)
        return undefined;
    const record = value;
    if ('error' in record)
        return undefined;
    const agent = record.agent;
    if (typeof agent === 'object' && agent !== null && 'session' in agent) {
        return agent.session;
    }
    if ('session' in record)
        return record.session;
    if ('snapshotEvents' in record)
        return value;
    return undefined;
}
function messageOf(error) {
    return error instanceof Error ? error.message : String(error);
}
export class RemoteSessionUiReader {
    surfaces;
    watches = new Map();
    disposed = false;
    constructor(surfaces) {
        this.surfaces = surfaces;
    }
    async read(kind, sessionId) {
        if (this.disposed)
            return { available: false, state: null };
        const service = kind === 'forge' ? this.surfaces.forgePanel : this.surfaces.worktreeUi;
        if (service?.follow === undefined)
            return { available: false, state: null };
        const key = `${kind}\u0000${sessionId}`;
        let watch = this.watches.get(key);
        if (watch === undefined) {
            const session = await this.resolveSession(sessionId);
            if (session === undefined) {
                return {
                    available: false,
                    state: null,
                    error: {
                        code: 'session-unavailable',
                        message: 'the session is not available on this PC',
                    },
                };
            }
            if (this.disposed)
                return { available: false, state: null };
            watch = this.startWatch(key, service, session);
        }
        this.touch(key, watch);
        if (!watch.ready) {
            await new Promise((resolve) => {
                const timer = setTimeout(resolve, 3_000);
                watch?.waiters.push(() => {
                    clearTimeout(timer);
                    resolve();
                });
            });
        }
        const current = this.watches.get(key);
        if (current === undefined)
            return { available: false, state: null };
        return {
            available: true,
            state: current.state,
            ...(current.error === undefined ? {} : { error: current.error }),
        };
    }
    async revisit(kind, sessionId) {
        if (this.disposed)
            return { available: false, state: null };
        const service = kind === 'forge' ? this.surfaces.forgePanel : this.surfaces.worktreeUi;
        if (service?.revisit !== undefined) {
            const session = await this.resolveSession(sessionId);
            if (session !== undefined) {
                try {
                    const state = await service.revisit(session, AbortSignal.timeout(8_000));
                    const key = `${kind}\u0000${sessionId}`;
                    const watch = this.watches.get(key);
                    if (state !== null && state !== undefined && watch !== undefined)
                        watch.state = state;
                }
                catch {
                    // A failed revisit keeps the last known state; the next read reports availability.
                }
            }
        }
        return await this.read(kind, sessionId);
    }
    dispose() {
        if (this.disposed)
            return;
        this.disposed = true;
        for (const watch of this.watches.values()) {
            if (watch.timer !== undefined)
                clearTimeout(watch.timer);
            watch.controller.abort();
        }
        this.watches.clear();
    }
    async resolveSession(sessionId) {
        const live = this.surfaces.sessions?.get(sessionId);
        if (live !== undefined)
            return live;
        const agent = this.surfaces.agents?.get(sessionId);
        if (agent?.session !== undefined)
            return agent.session;
        const controller = this.surfaces.sessionController;
        if (controller?.resolveAgent === undefined)
            return undefined;
        try {
            return sessionOfResolved(await controller.resolveAgent(sessionId));
        }
        catch {
            return undefined;
        }
    }
    startWatch(key, service, session) {
        const controller = new AbortController();
        const watch = { controller, waiters: [], state: null, ready: false, timer: undefined };
        this.watches.set(key, watch);
        const ready = () => {
            if (watch.ready)
                return;
            watch.ready = true;
            for (const waiter of watch.waiters.splice(0))
                waiter();
        };
        void (async () => {
            try {
                const stream = service.follow?.(session, controller.signal);
                if (stream === undefined)
                    return;
                for await (const state of stream) {
                    if (this.watches.get(key) !== watch)
                        return;
                    watch.state = state;
                    ready();
                }
            }
            catch (error) {
                if (this.watches.get(key) === watch) {
                    watch.error = { code: 'ui-status-unavailable', message: messageOf(error) };
                }
            }
            finally {
                ready();
            }
        })();
        return watch;
    }
    touch(key, watch) {
        if (watch.timer !== undefined)
            clearTimeout(watch.timer);
        watch.timer = setTimeout(() => {
            if (this.watches.get(key) !== watch)
                return;
            this.watches.delete(key);
            watch.controller.abort();
        }, 60_000);
        watch.timer.unref?.();
    }
}
