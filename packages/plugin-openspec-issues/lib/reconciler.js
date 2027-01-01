export class Reconciler {
    #config;
    #adapters;
    #engine;
    #store;
    #timers;
    #now;
    #random;
    #timerIds = new Map();
    #scanning = new Set();
    #rerun = new Set();
    #started = false;
    constructor(options) {
        this.#config = options.config;
        this.#adapters = options.adapters;
        this.#engine = options.engine;
        this.#store = options.store;
        this.#timers = options.timers ?? {
            setTimeout: (callback, ms) => setTimeout(callback, ms),
            clearTimeout: (id) => clearTimeout(id),
        };
        this.#now = options.now ?? (() => Date.now());
        this.#random = options.random ?? (() => Math.random());
    }
    start() {
        if (this.#started)
            return;
        this.#started = true;
        for (const binding of this.#config.bindings)
            this.#schedule(binding, 0);
    }
    stop() {
        this.#started = false;
        for (const id of this.#timerIds.values())
            this.#timers.clearTimeout(id);
        this.#timerIds.clear();
        this.#rerun.clear();
    }
    trigger(bindingId) {
        for (const binding of this.#config.bindings) {
            if (bindingId !== undefined && binding.id !== bindingId)
                continue;
            this.#schedule(binding, 0);
        }
    }
    #jitter(intervalMs) {
        return Math.floor(this.#random() * Math.min(30_000, intervalMs * 0.1));
    }
    #schedule(binding, delay) {
        if (!this.#started)
            return;
        const previous = this.#timerIds.get(binding.id);
        if (previous !== undefined)
            this.#timers.clearTimeout(previous);
        const id = this.#timers.setTimeout(() => {
            this.#timerIds.delete(binding.id);
            void this.#run(binding, false);
        }, delay);
        this.#timerIds.set(binding.id, id);
    }
    async #run(binding, manual) {
        if (!this.#started && !manual)
            return;
        if (this.#scanning.has(binding.id)) {
            this.#rerun.add(binding.id);
            return;
        }
        this.#scanning.add(binding.id);
        try {
            await this.scanBinding(binding);
        }
        finally {
            this.#scanning.delete(binding.id);
            if (this.#started) {
                const again = this.#rerun.delete(binding.id);
                if (again)
                    this.#schedule(binding, 0);
                else
                    this.#schedule(binding, this.#config.scanIntervalSeconds * 1000 +
                        this.#jitter(this.#config.scanIntervalSeconds * 1000));
            }
        }
    }
    async scanBinding(binding) {
        const adapter = this.#adapters.get(binding.provider);
        if (adapter === undefined)
            throw new Error('openspec-issues: provider adapter is unavailable');
        const state = this.#store.read();
        const bindingState = state.bindings[binding.id] ?? {};
        const now = this.#now();
        if (bindingState.backoffUntil !== undefined && Date.parse(bindingState.backoffUntil) > now)
            return;
        const lastSweep = bindingState.lastFullSweepAt === undefined ? 0 : Date.parse(bindingState.lastFullSweepAt);
        const full = lastSweep === 0 || now - lastSweep >= this.#config.fullSweepSeconds * 1000;
        try {
            const scan = await adapter.listCandidateIssues(binding, full ? undefined : bindingState.cursor);
            const known = Object.values(state.items).filter((item) => item.bindingId === binding.id);
            const numbers = new Set([
                ...scan.issues.map((issue) => issue.number),
                ...known.map((item) => item.issueNumber),
            ]);
            const observations = new Map();
            for (const number of numbers)
                observations.set(number, await adapter.observeIssue(binding, number));
            const pulls = [];
            for (const item of known) {
                if (item.state === 'done' || item.phase === undefined)
                    continue;
                const pr = [...item.prs].reverse().find((entry) => entry.phase === item.phase);
                if (pr === undefined || pr.state !== 'open')
                    continue;
                pulls.push(await adapter.observePullRequest(binding, pr.number));
            }
            for (const observation of observations.values())
                await this.#engine.processIssue(binding, observation);
            for (const pull of pulls)
                await this.#engine.processPull(binding, pull);
            await this.#engine.dispatchPending(binding);
            await this.#engine.syncActiveSessions();
            const cursor = scan.cursor ?? bindingState.cursor;
            this.#store.update((draft) => {
                draft.bindings[binding.id] = {
                    ...(cursor === undefined ? {} : { cursor }),
                    lastScanAt: new Date(this.#now()).toISOString(),
                    ...(full ? { lastFullSweepAt: new Date(this.#now()).toISOString() } : {}),
                };
                if (draft.bindings[binding.id] !== undefined)
                    delete draft.bindings[binding.id]?.lastError;
            });
        }
        catch (error) {
            const retryAfter = error instanceof Error && 'retryAfterMs' in error
                ? Number(error.retryAfterMs)
                : NaN;
            const attempts = (bindingState.backoffMs ?? 1000) * 2;
            const delay = Number.isFinite(retryAfter) && retryAfter > 0
                ? retryAfter
                : Math.min(attempts, 15 * 60 * 1000);
            this.#store.update((draft) => {
                draft.bindings[binding.id] = {
                    ...draft.bindings[binding.id],
                    ...(draft.bindings[binding.id]?.cursor === undefined
                        ? {}
                        : { cursor: draft.bindings[binding.id]?.cursor }),
                    backoffMs: delay,
                    backoffUntil: new Date(this.#now() + delay).toISOString(),
                    lastError: error instanceof Error ? error.message.slice(0, 200) : 'provider scan failed',
                };
            });
        }
    }
}
