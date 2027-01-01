import { ProviderError, } from './provider-contract.js';
const ACTIVE_JOB_STATES = new Set(['queued', 'unknown', 'dispatching']);
export class Reconciler {
    #config;
    #adapters;
    #bindingAdapters;
    #engine;
    #store;
    #timers;
    #now;
    #random;
    #assertOwnerCurrent;
    #timerIds = new Map();
    #scanning = new Map();
    #rerun = new Set();
    #started = false;
    #generation = 0;
    #runToken = 0;
    constructor(options) {
        this.#config = options.config;
        this.#adapters = options.adapters ?? new Map();
        this.#bindingAdapters = options.bindingAdapters ?? new Map();
        this.#engine = options.engine;
        this.#store = options.store;
        this.#timers = options.timers ?? {
            setTimeout: (callback, ms) => setTimeout(callback, ms),
            clearTimeout: (id) => clearTimeout(id),
        };
        this.#now = options.now ?? (() => Date.now());
        this.#random = options.random ?? (() => Math.random());
        this.#assertOwnerCurrent = options.assertOwnerCurrent;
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
        this.#generation += 1;
        for (const id of this.#timerIds.values())
            this.#timers.clearTimeout(id);
        this.#timerIds.clear();
        this.#scanning.clear();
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
    #ownerCurrent() {
        if (this.#assertOwnerCurrent === undefined)
            return true;
        try {
            this.#assertOwnerCurrent();
            return true;
        }
        catch {
            this.stop();
            return false;
        }
    }
    #checkActive(active) {
        if (!active())
            return false;
        return this.#ownerCurrent();
    }
    #schedule(binding, delay) {
        if (!this.#started)
            return;
        if (!this.#ownerCurrent())
            return;
        const previous = this.#timerIds.get(binding.id);
        if (previous !== undefined)
            this.#timers.clearTimeout(previous);
        const id = this.#timers.setTimeout(() => {
            this.#timerIds.delete(binding.id);
            void this.#run(binding);
        }, delay);
        this.#timerIds.set(binding.id, id);
    }
    async #run(binding) {
        if (!this.#started)
            return;
        if (this.#scanning.has(binding.id)) {
            this.#rerun.add(binding.id);
            return;
        }
        const generation = this.#generation;
        const token = ++this.#runToken;
        this.#scanning.set(binding.id, token);
        const active = () => this.#started && generation === this.#generation;
        try {
            if (this.#checkActive(active))
                await this.#scan(binding, active);
        }
        catch {
            // A storage failure must not reject a timer callback.
        }
        finally {
            if (this.#scanning.get(binding.id) === token)
                this.#scanning.delete(binding.id);
            if (this.#started && generation === this.#generation) {
                if (this.#rerun.delete(binding.id)) {
                    this.#schedule(binding, 0);
                }
                else {
                    const interval = this.#config.scanIntervalSeconds * 1000;
                    this.#schedule(binding, interval + this.#jitter(interval));
                }
            }
        }
    }
    async #isolated(run) {
        try {
            await run();
        }
        catch {
            // One item or session failure stays isolated from the binding scan and other bindings.
        }
    }
    async scanBinding(binding) {
        const generation = this.#generation;
        await this.#scan(binding, () => generation === this.#generation);
    }
    async #scan(binding, active) {
        if (!this.#checkActive(active))
            return;
        const adapter = this.#bindingAdapters.get(binding.id) ?? this.#adapters.get(binding.provider);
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
            if (!this.#checkActive(active))
                return;
            const scan = await adapter.listCandidateIssues(binding, full ? undefined : bindingState.cursor);
            if (!this.#checkActive(active))
                return;
            const known = Object.values(state.items).filter((item) => item.bindingId === binding.id);
            const numbers = new Set([
                ...scan.issues.map((issue) => issue.number),
                ...known.map((item) => item.issueNumber),
            ]);
            const observations = new Map();
            for (const number of numbers) {
                if (!this.#checkActive(active))
                    return;
                let observation;
                try {
                    observation = await adapter.observeIssue(binding, number);
                }
                catch (error) {
                    if (error instanceof ProviderError && error.code === 'not-found')
                        continue;
                    throw error;
                }
                if (!this.#checkActive(active))
                    return;
                observations.set(number, observation);
            }
            const pulls = [];
            for (const item of known) {
                if (item.state === 'done' || item.phase === undefined)
                    continue;
                const pr = [...item.prs].reverse().find((entry) => entry.phase === item.phase);
                if (pr === undefined || pr.state === 'closed')
                    continue;
                if (!this.#checkActive(active))
                    return;
                let pull;
                try {
                    pull = await adapter.observePullRequest(binding, pr.number);
                }
                catch (error) {
                    if (error instanceof ProviderError && error.code === 'not-found')
                        continue;
                    throw error;
                }
                if (!this.#checkActive(active))
                    return;
                pulls.push(pull);
            }
            for (const observation of observations.values()) {
                if (!this.#checkActive(active))
                    return;
                await this.#isolated(() => this.#engine.processIssue(binding, observation));
                if (!this.#checkActive(active))
                    return;
            }
            for (const pull of pulls) {
                if (!this.#checkActive(active))
                    return;
                await this.#isolated(() => this.#engine.processPull(binding, pull));
                if (!this.#checkActive(active))
                    return;
            }
            if (!this.#checkActive(active))
                return;
            await this.#isolated(() => this.#engine.dispatchPending(binding));
            if (!this.#checkActive(active))
                return;
            const sessions = new Set();
            for (const item of Object.values(this.#store.read().items)) {
                if (item.bindingId !== binding.id)
                    continue;
                if (item.job !== undefined && ACTIVE_JOB_STATES.has(item.job.state)) {
                    sessions.add(item.sessionId);
                }
            }
            for (const sessionId of sessions) {
                if (!this.#checkActive(active))
                    return;
                await this.#isolated(() => this.#engine.syncSession(sessionId));
                if (!this.#checkActive(active))
                    return;
            }
            if (!this.#checkActive(active))
                return;
            const cursor = scan.cursor ?? bindingState.cursor;
            const stamp = new Date(this.#now()).toISOString();
            this.#store.update((draft) => {
                const previous = draft.bindings[binding.id];
                draft.bindings[binding.id] = {
                    ...previous,
                    ...(cursor === undefined ? {} : { cursor }),
                    lastScanAt: stamp,
                    ...(full
                        ? { lastFullSweepAt: stamp }
                        : previous?.lastFullSweepAt === undefined
                            ? {}
                            : { lastFullSweepAt: previous.lastFullSweepAt }),
                };
                if (draft.bindings[binding.id] !== undefined)
                    delete draft.bindings[binding.id]?.lastError;
            });
        }
        catch (error) {
            if (!this.#checkActive(active))
                return;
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
                    backoffMs: delay,
                    backoffUntil: new Date(this.#now() + delay).toISOString(),
                    lastError: error instanceof Error ? error.message.slice(0, 200) : 'provider scan failed',
                };
            });
        }
    }
}
