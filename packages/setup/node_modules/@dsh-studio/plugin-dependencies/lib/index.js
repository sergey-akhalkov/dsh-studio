/**
 * Dependencies Host entry: local repository settings status, task
 * reconciliation, run admission/finish, maintenance journal, incidents, and
 * lifecycle cleanup. The Host never calls a forge directly.
 */
import { classifyDisposal } from './lifecycle.js';
import { createDependenciesHost, } from './runtime.js';
import { createStatusRoute } from './status-route.js';
import { createDependenciesTools } from './tools.js';
/** Cordis plugin name, equal to the package name. */
export const name = '@dsh-studio/plugin-dependencies';
/** Optional services are looked up dynamically so status works without Schedule. */
export const inject = [];
export { Config } from './config.js';
export { createDependenciesHost, DependenciesRuntime } from './runtime.js';
export { DEPENDENCIES_STATUS_ROUTE } from './status-route.js';
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function readProperty(target, key) {
    try {
        return target[key];
    }
    catch {
        return undefined;
    }
}
function getService(scope, name) {
    try {
        return scope.get(name);
    }
    catch {
        return undefined;
    }
}
function readFiberEntry(scope) {
    try {
        const fiber = readProperty(scope, 'fiber');
        if (!isRecord(fiber))
            return undefined;
        return fiber.entry;
    }
    catch {
        return undefined;
    }
}
function registerStatusRoute(scope, runtime) {
    const connection = getService(scope, 'connection');
    const registry = connection?.fetch;
    if (registry === undefined || typeof registry.register !== 'function')
        return false;
    const route = createStatusRoute(runtime);
    const register = () => {
        const dispose = registry.register?.(route);
        return () => {
            if (typeof dispose === 'function')
                dispose();
        };
    };
    const effect = readProperty(scope, 'effect');
    if (typeof effect === 'function')
        effect.call(scope, register);
    else
        register();
    return true;
}
function registerToolsOn(scope, runtime) {
    const tools = getService(scope, 'tools');
    if (tools === undefined || typeof tools.register !== 'function')
        return;
    const register = () => {
        const disposers = createDependenciesTools(runtime).map((tool) => tools.register?.(tool));
        return () => {
            for (const dispose of disposers) {
                if (typeof dispose === 'function')
                    dispose();
            }
        };
    };
    const effect = readProperty(scope, 'effect');
    if (typeof effect === 'function')
        effect.call(scope, register);
    else
        register();
}
/**
 * Register the read-only status route, the Host tools, and the task lifecycle.
 * Shutdown and HMR replacement leave tasks untouched; live row disable pauses
 * owned tasks and bundle removal deletes them without touching user tasks.
 */
export function apply(ctx, rawConfig = {}, options = {}) {
    const hostCtx = ctx;
    const runtime = createDependenciesHost(hostCtx, rawConfig, options);
    const log = (message) => {
        try {
            if (options.log !== undefined)
                options.log(message);
            else
                console.error(`[${name}] ${message}`);
        }
        catch {
            // Logging must never break plugin lifecycle.
        }
    };
    const inject = readProperty(hostCtx, 'inject');
    const injectService = typeof inject === 'function'
        ? inject
        : undefined;
    if (!registerStatusRoute(hostCtx, runtime) && injectService !== undefined) {
        try {
            injectService.call(hostCtx, ['connection'], (scope) => {
                registerStatusRoute(scope, runtime);
            });
        }
        catch (error) {
            log(`connection injection failed: ${String(error)}`);
        }
    }
    if (injectService !== undefined) {
        try {
            injectService.call(hostCtx, ['tools'], (scope) => {
                registerToolsOn(scope, runtime);
            });
        }
        catch (error) {
            log(`tool injection failed: ${String(error)}`);
        }
    }
    else {
        registerToolsOn(hostCtx, runtime);
    }
    const entry = readFiberEntry(hostCtx);
    const effect = readProperty(hostCtx, 'effect');
    if (typeof effect !== 'function') {
        void runtime.start().catch((error) => log(`startup failed: ${String(error)}`));
        return;
    }
    ;
    effect.call(hostCtx, () => {
        void runtime.start().catch((error) => log(`startup failed: ${String(error)}`));
        let disposed = false;
        let tickInFlight;
        let tickQueued = false;
        const runTick = () => {
            if (disposed)
                return;
            if (tickInFlight !== undefined) {
                tickQueued = true;
                return;
            }
            const run = runtime
                .reconcile()
                .catch((error) => {
                log(`background reconciliation failed: ${String(error)}`);
            })
                .then(() => {
                tickInFlight = undefined;
                if (tickQueued && !disposed) {
                    tickQueued = false;
                    runTick();
                }
            });
            tickInFlight = run;
        };
        const intervalMs = options.reconcileIntervalMs ?? 60_000;
        let stopTimer;
        if (intervalMs > 0) {
            let timerStarted = false;
            const setIntervalMethod = readProperty(hostCtx, 'setInterval');
            if (typeof setIntervalMethod === 'function') {
                try {
                    const dispose = setIntervalMethod.call(hostCtx, () => {
                        runTick();
                    }, intervalMs);
                    if (typeof dispose === 'function') {
                        stopTimer = dispose;
                        timerStarted = true;
                    }
                }
                catch (error) {
                    log(`Host timer service unavailable; using global timer: ${String(error)}`);
                }
            }
            if (!timerStarted) {
                const handle = globalThis.setInterval(() => {
                    runTick();
                }, intervalMs);
                handle.unref?.();
                stopTimer = () => globalThis.clearInterval(handle);
            }
        }
        const on = readProperty(hostCtx, 'on');
        const offs = [];
        if (typeof on === 'function') {
            for (const event of [
                'loader/volatile-update',
                'schedule/changed',
                'loader/config-update',
                'plugin-manager/changed',
                'hmr/reload',
            ]) {
                try {
                    const off = on.call(hostCtx, event, () => {
                        runTick();
                    });
                    if (typeof off === 'function')
                        offs.push(off);
                }
                catch (error) {
                    log(`event subscription ${event} failed: ${String(error)}`);
                }
            }
            try {
                const offSession = on.call(hostCtx, 'session/event', (session, event) => {
                    if (!isRecord(event) || event.type !== 'turn/end')
                        return;
                    const id = isRecord(session) && typeof session.id === 'string' ? session.id : undefined;
                    if (id === undefined)
                        return;
                    void runtime
                        .sessionEnded(id, isRecord(event.data) ? event.data.reason : undefined)
                        .catch((error) => log(`session end handling failed: ${String(error)}`));
                });
                if (typeof offSession === 'function')
                    offs.push(offSession);
            }
            catch (error) {
                log(`session event subscription failed: ${String(error)}`);
            }
            try {
                const offGoal = on.call(hostCtx, 'goal/changed', (payload) => {
                    if (!isRecord(payload) || !isRecord(payload.agent))
                        return;
                    const id = typeof payload.agent.id === 'string' ? payload.agent.id : undefined;
                    if (id === undefined)
                        return;
                    const change = isRecord(payload.change) ? payload.change : undefined;
                    const operation = typeof change?.operation === 'string' ? change.operation : undefined;
                    void runtime
                        .goalChanged(id, operation)
                        .catch((error) => log(`goal change handling failed: ${String(error)}`));
                });
                if (typeof offGoal === 'function')
                    offs.push(offGoal);
            }
            catch (error) {
                log(`goal change subscription failed: ${String(error)}`);
            }
        }
        return async () => {
            disposed = true;
            stopTimer?.();
            for (const off of offs)
                off();
            if (tickInFlight !== undefined)
                await tickInFlight.catch(() => undefined);
            const kind = classifyDisposal(entry);
            if (kind === 'shutdown') {
                try {
                    await runtime.stopHostCleanly();
                }
                catch (error) {
                    log(`clean Host stop could not be recorded: ${String(error)}`);
                }
                return;
            }
            if (kind !== 'row-disabled' && kind !== 'bundle-removed')
                return;
            try {
                await runtime.teardown(kind);
            }
            catch (error) {
                log(`lifecycle teardown failed: ${String(error)}`);
            }
        };
    });
}
